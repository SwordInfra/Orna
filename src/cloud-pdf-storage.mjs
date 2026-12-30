import {entitlementLimits} from './cloud-entitlements.mjs';
import {hasFileSchemeAccess} from './browser/identity.mjs';
import {bookKey,createRecordStore} from './record-store.mjs';
import {ACCOUNT_KEY,cloudCredential,credentialScope,sameCredential} from './account-client.mjs';
import {LIBRARY_KEY,libraryKey} from './cloud-library.mjs';
import {cloudPdfUrl,cloudLocalPdf} from './cloud-progress.mjs';
import {cloudReaderPath,normalizePdfUrl} from './core.mjs';
import {PDF_STORAGE_KEY,resetHeaders} from './reading-reset.mjs';
export {PDF_STORAGE_KEY};
const API='https://swordlab.dev/api/orna/v1/pdf/';
const LIMIT=1024**3, PART_SIZE=8*1024*1024;
const localPdf=cloudLocalPdf;
const descriptor=book=>localPdf(book)?{kind:'record',source:'local_pdf',local_id:book.cloudLocalId}:cloudPdfUrl(book)?{kind:'record',source:'online_pdf',url:book.url}:null;
const enabledFor=(cfg,book)=>localPdf(book)?cfg?.localEnabled:cfg?.enabled;
const prefersCloud=(state,book)=>enabledFor(state,book)&&(localPdf(book)||state.preference==='cloud');
const anyEnabled=cfg=>cfg?.enabled||cfg?.localEnabled;
const fail=code=>Object.assign(Error(code),{code});
// A known, currently inaccessible historical locator is not a missing
// upload slot. Keep transient failures distinct from definitive read errors.
const unavailableLocator=new Set(['pdf_provider_authorization_required','pdf_provider_unavailable',
  'pdf_missing','drive_object_changed','drive_object_mismatch','drive_integrity_mismatch']);
// Only legacy settings without a provider field default to Orna Cloud.
// An explicit unsupported/malformed selection must never initiate an R2 upload.
const selectedProvider=remote=>Object.hasOwn(remote,'pdf_storage_provider')
  ?typeof remote.pdf_storage_provider==='string'?remote.pdf_storage_provider:'unsupported'
  :'orna_cloud';
const restoreConfig=state=>({scope:state.scope,userId:state.userId,resetVersion:state.resetVersion,enabled:state.enabled,
  localEnabled:Boolean(state.localEnabled),preference:state.preference,provider:state.provider??'orna_cloud'});
const AUTO_SLOTS=5, MAX_ATTEMPTS=6, MAX_BACKOFF=30*60*1000;
const refusals=new Set(['storage_quota_exceeded','pdf_record_required','pdf_storage_not_entitled',...unavailableLocator]);
const permanentFailures=new Set(['invalid_pdf','too_large','not_found']);

// Only the current rejected addition is excluded. A newer edit, another local
// PDF at the same path, or a lost acknowledgement is not evidence of refusal.
function automaticQueue(books,catalog,cfg,records){
  const rejected=new Map();
  for(const [key,row] of Object.entries(catalog.quotaRejected||{})){
    const pending=catalog.pending?.[key];
    if(row?.mutationId&&pending?.mutation_id===row.mutationId&&pending.payload?.kind==='record'){
      rejected.set(row.bookId,pending.payload);
    }
  }
  const now=Date.now(),list=[];
  for(const book of books){
    const d=descriptor(book);
    if(!d||!enabledFor(cfg,book))continue;
    const p=rejected.get(book.id);
    if(p?.source===d.source&&(localPdf(book)?p.local_id===d.local_id:p.url===d.url))continue;
    const entry=records[book.id],failed=entry?.status==='error'||(entry?.status==='stored'&&entry.retryAt!=null);
    const refused=failed&&refusals.has(entry.reason);
    // Older clients could exhaust the upload budget on a quota refusal.
    // Recheck after the normal maximum delay even if the limit is unchanged.
    const retryAt=refused?Math.min(entry.retryAt,(entry.checkedAt??now)+MAX_BACKOFF):entry?.retryAt;
    const waiting=failed&&retryAt>now;
    if(waiting&&(refused||retryAt===Number.MAX_SAFE_INTEGER))continue;
    const reserved=entry?.status==='uploading'||(failed&&!refused);
    list.push({book,reserved,waiting,checkedAt:entry&&entry.title===book.title?entry.checkedAt:0});
  }
  return list.sort((a,b)=>Number(b.reserved)-Number(a.reserved)||a.checkedAt-b.checkedAt);
}

function r2Url(raw,user,key){
  const u=new URL(raw);
  if(u.protocol!=='https:'||u.port||u.username||u.password||u.hash||!/^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/.test(u.hostname)||
    !u.pathname.startsWith('/orna-storage/'+encodeURIComponent(user)+'/'+key+'/')||
    !/^[a-f0-9]{64}$/.test(u.searchParams.get('X-Amz-Signature')||''))throw fail('invalid_signed_url');
  return u;
}
// /open-direct is authenticated; its returned URL may represent either the
// historical R2 object or a ticket for the exact account-scoped record.
// Never use this broader validator for R2 upload URLs.
function readUrl(raw,user,key){
  const u=new URL(raw);
  if(u.origin==='https://swordlab.dev'){
    const ticket=u.searchParams.get('ticket');
    if(u.username||u.password||u.hash||u.pathname!=='/api/orna/v1/pdf/'+key+'/content'||
      [...u.searchParams.keys()].length!==1||!ticket||ticket.length>2048||!/^[-_A-Za-z0-9]+\.[-_A-Za-z0-9]+\.[-_A-Za-z0-9]+$/.test(ticket))throw fail('invalid_signed_url');
    return u;
  }
  return r2Url(raw,user,key);
}
async function* readPdfParts(response,controller){
  if(!response.ok)throw fail(response.status===404?'not_found':'source_unavailable');
  if(Number(response.headers.get('content-length'))>LIMIT)throw fail('too_large');
  const reader=response.body?.getReader();if(!reader)throw fail('invalid_pdf');
  let buffer=new Uint8Array(PART_SIZE),used=0,total=0,validated=false;
  try{
    for(;;){
      const timeout=setTimeout(()=>controller.abort(),60000);
      let next;try{next=await reader.read();}finally{clearTimeout(timeout);}
      if(next.done)break;
      const chunk=next.value;total+=chunk.byteLength;if(total>LIMIT)throw fail('too_large');
      for(let offset=0;offset<chunk.byteLength;){
        const n=Math.min(PART_SIZE-used,chunk.byteLength-offset);
        buffer.set(chunk.subarray(offset,offset+n),used);offset+=n;used+=n;
        if(!validated&&used>=5){if(String.fromCharCode(...buffer.subarray(0,5))!=='%PDF-')throw fail('invalid_pdf');validated=true;}
        if(used===PART_SIZE){yield buffer;buffer=new Uint8Array(PART_SIZE);used=0;}
      }
    }
    if(!validated)throw fail('invalid_pdf');
    if(used)yield buffer.subarray(0,used);
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
export function createPdfStorage(browser,fetcher=fetch,{onSettingsInvalidated=()=>{},onLocalEnabled=()=>{},authorizedFetch=(url,opts)=>fetcher(url,opts)}={}){
  const storage=browser.storage.local;
  const recordStore=createRecordStore(storage);
  let config=null,running=null,queue=Promise.resolve(),activeBook=null;
  const pendingRetries=new Map();
  const serial=fn=>{const p=queue.then(fn,fn);queue=p.catch(()=>{});return p;};
  async function credential(){
    const c=(await storage.get(ACCOUNT_KEY))[ACCOUNT_KEY];
    return cloudCredential(c);
  }
  async function sessionScope(){const c=await credential();return credentialScope(c);}
  async function rawSnapshot(){
    const {[ACCOUNT_KEY]:account,[PDF_STORAGE_KEY]:state}=await storage.get([ACCOUNT_KEY,PDF_STORAGE_KEY]);
    const scope=await credentialScope(cloudCredential(account));
    return scope&&state?.scope===scope?state:{records:{},enabled:false,preference:'source'};
  }
  async function snapshot(){
    const state=await rawSnapshot(),records={...state.records};
    for(const [id,entry] of Object.entries(records)){
      const active=activeBook?.id===id&&activeBook.scope===state.scope;
      const pending=pendingRetries.get(id)===state.scope;
      if((pending||active&&activeBook.force&&activeBook.phase==='checking')&&(entry.status!=='stored'||entry.reason==='pdf_storage_not_entitled'))records[id]={...entry,status:'uploading'};
      else if(entry.status==='uploading'&&!active)records[id]={...entry,status:'error',reason:'transfer_interrupted'};
    }
    // Old upload diagnostics may outlive a deleted local record.
    if(Object.values(records).some(entry=>entry.reason==='storage_quota_exceeded')){
      const ids=new Set((await recordStore.identities()).map(book=>book.id));
      for(const [id,entry] of Object.entries(records))if(entry.reason==='storage_quota_exceeded'&&!ids.has(id))delete records[id];
    }
    return {...state,records};
  }
  function invalidateForReset(){
    return serial(()=>{config=null;pendingRetries.clear();});
  }
  async function configure(remote,expectedToken){
    const c=await credential();if(!c||expectedToken&&(typeof expectedToken==='string'?c.token!==expectedToken:!sameCredential(c,expectedToken)))return;
    if(c.user?.id&&c.user.id!==remote.user_id)throw Error('Account changed');
    const scope=await credentialScope(c);
    const next={scope,userId:remote.user_id,...(remote.reading_reset?{resetVersion:remote.reading_reset.version}:{}),enabled:remote.sync_mode==='orna_cloud'&&remote.store_online_pdfs===true,localEnabled:remote.sync_mode==='orna_cloud'&&remote.sync_local_pdfs===true,preference:remote.online_pdf_preference==='cloud'?'cloud':'source',provider:selectedProvider(remote)};
    await serial(async()=>{
      if(!sameCredential(await credential(),c))return;
      const state=await rawSnapshot();
      const sameAccount=state.userId===next.userId&&state.scope===scope&&state.resetVersion===next.resetVersion;
      const storageLimit=entitlementLimits(remote)?.storage_bytes??(sameAccount?state.storageLimit:undefined);
      const capacityExpanded=sameAccount&&storageLimit!==undefined&&storageLimit>(state.storageLimit??0);
      const {storageLimit:oldLimit,records:oldRecords,...persisted}=state;
      if(config&&JSON.stringify(config)===JSON.stringify(next)&&sameAccount&&oldLimit===storageLimit)return;
      if(!sameAccount)pendingRetries.clear();
      // Capacity changes alone do not invalidate an in-flight archive.
      if(!config||JSON.stringify(config)!==JSON.stringify(next))config=next;
      if(JSON.stringify(persisted)===JSON.stringify(next)&&oldLimit===storageLimit)return;
      const records=anyEnabled(next)&&sameAccount?Object.fromEntries(
        Object.entries(state.records).filter(([,entry])=>entry.source==='local_pdf'?next.localEnabled:next.enabled)):{};
      const providerChanged=sameAccount&&(state.provider??'orna_cloud')!==next.provider;
      if(capacityExpanded||providerChanged)for(const [id,entry] of Object.entries(records)){
        if(entry.status!=='uploading'&&(capacityExpanded&&entry.reason==='storage_quota_exceeded'||providerChanged&&entry.reason==='pdf_provider_unavailable'))
          records[id]={...entry,attempts:0,retryAt:0};
      }
      // Do not write status for legacy servers that do not advertise PDF storage.
      if(remote.store_online_pdfs!==undefined||remote.sync_local_pdfs!==undefined||state.scope===scope)
        await storage.set({[PDF_STORAGE_KEY]:{...next,...(storageLimit!==undefined?{storageLimit}:{}),records}});
      if(next.localEnabled&&!state.localEnabled)onLocalEnabled();
    });
  }
  const active=async(c,cfg)=>config===cfg&&sameCredential(await credential(),c);
  async function request(key,c,cfg,method='GET',body,op='',signal){
    signal?.throwIfAborted();
    const deadline=AbortSignal.timeout(20000);
    const response=await authorizedFetch(API+key+op,{method,headers:{...resetHeaders(cfg.resetVersion),Authorization:'Bearer '+c.token,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,credentials:'omit',cache:'no-store',redirect:'error',signal:signal?AbortSignal.any([signal,deadline]):deadline},c);
    signal?.throwIfAborted();
    if(!response.ok){
      const code=await response.json().then(v=>v?.error).catch(()=>null);
      if(code==='reading_reset_required'||code==='clear_in_progress')onSettingsInvalidated();
      if([400,403,404,409].includes(response.status)&&(refusals.has(code)||code==='invalid_pdf'))throw fail(code);
      throw fail(['pdf_retry','upload_expired','pdf_storage_inactive','sync_mode_inactive','direct_upload_unconfigured'].includes(code)?code:'storage_unavailable');
    }
    return response.json();
  }
  async function setRecord(c,cfg,book,status,reason){
    return serial(async()=>{
      if(!await active(c,cfg))return;
      const state=await rawSnapshot();
      const previous=state.records[book.id],now=Date.now();
      let record={status,title:book.title,checkedAt:now,source:descriptor(book).source};
      if(status==='uploading')record={...previous,...record};
      if(status==='missing'&&reason)record.reason=reason;
      if(status==='error'){
        const refused=refusals.has(reason);
        const sameKind=refused===refusals.has(previous?.reason);
        const attempts=(sameKind?previous?.attempts||0:0)+1;
        // A failed status check does not undo a previously confirmed upload.
        // Keep the retry information so it cannot block the queue indefinitely.
        if(previous?.status==='stored'&&!unavailableLocator.has(reason)&&!['pdf_storage_inactive','sync_mode_inactive'].includes(reason)){
          record.status='stored';
        }
        // Space can be freed without a plan change. Quota probes back off
        // without consuming the retry budget for transient failures.
        const exhausted=permanentFailures.has(reason)||(!refused&&attempts>=MAX_ATTEMPTS);
        const retryAt=exhausted?Number.MAX_SAFE_INTEGER:now+Math.min(MAX_BACKOFF,120000*2**(attempts-1));
        Object.assign(record,{reason:reason||'transfer_failed',attempts,retryAt});
      }
      const records={...state.records,[book.id]:record};
      if(activeBook?.id===book.id&&activeBook.scope===cfg.scope){
        activeBook.phase=status==='uploading'?'uploading':'settled';
        if(status==='uploading'||status==='stored')pendingRetries.delete(book.id);
      }
      await storage.set({[PDF_STORAGE_KEY]:{...cfg,...(state.storageLimit!==undefined?{storageLimit:state.storageLimit}:{}),records}});
      return record;
    });
  }
  async function eligible(c,cfg,book,key){
    if(!await active(c,cfg))return false;
    const {[LIBRARY_KEY]:catalog}=await storage.get(LIBRARY_KEY);
    const saved=await recordStore.get(book.id);
    const p=catalog?.known?.[key]?.payload,d=descriptor(book);
    return enabledFor(cfg,book)&&catalog?.userId===cfg.userId&&catalog.mode==='orna_cloud'&&!catalog.consentRequired&&p?.source===d?.source&&
      (localPdf(book)?p.local_id===book.cloudLocalId&&saved?.cloudLocalId===book.cloudLocalId&&saved.url===book.url: p.url===book.url&&cloudPdfUrl(saved)===book.url);
  }
  async function process(c,cfg,book,key){
    let session,controller;
    try{
      if(!await eligible(c,cfg,book,key))return;
      const result=await request(key,c,cfg,'GET',undefined,'');
      if(result.status==='stored'){await setRecord(c,cfg,book,'stored');return;}
      if(result.status!=='missing')throw fail('storage_unavailable');
      // The historical locator is checked first; until external upload ships,
      // never transfer a missing PDF to a different backend.
      if(cfg.provider!=='orna_cloud')throw fail('pdf_provider_unavailable');
      if(localPdf(book)&&!book.url){await setRecord(c,cfg,book,'missing','local_file_unlinked');return;}
      const source=new URL(book.url),origins=[source.protocol+'//'+source.hostname+'/*'];
      const permitted=()=>localPdf(book)?normalizePdfUrl(book.url)?.startsWith('file:')&&hasFileSchemeAccess(browser):browser.permissions.contains({origins});
      if(!await permitted()){await setRecord(c,cfg,book,'missing',localPdf(book)?'local_file_permission_required':undefined);return;}
      await setRecord(c,cfg,book,'uploading');
      const start=await request(key,c,cfg,'POST',{},'/upload-start');
      if(start.status==='stored'){await setRecord(c,cfg,book,'stored');return;}
      if(typeof start.session!=='string'||start.partSize!==PART_SIZE||start.maxBytes!==LIMIT)throw fail('storage_unavailable');
      session=start.session;
      controller=new AbortController();
      const timeout=setTimeout(()=>controller.abort(),60000);
      let response;try{response=await fetcher(book.url,{method:'GET',credentials:'omit',cache:'no-store',redirect:localPdf(book)?'error':'follow',referrerPolicy:'no-referrer',signal:controller.signal});}finally{clearTimeout(timeout);}
      if(response.url&&!localPdf(book)){
        const final=new URL(response.url);
        if(!['https:','http:'].includes(final.protocol)||!await browser.permissions.contains({origins:[final.protocol+'//'+final.hostname+'/*']}))throw fail('unapproved_source');
      }
      let size=0;const parts=[];
      for await(const bytes of readPdfParts(response,controller)){
        if(!await eligible(c,cfg,book,key)||!await permitted())throw fail('cancelled');
        const partNumber=parts.length+1;
        const signed=await request(key,c,cfg,'POST',{session,partNumber,size:bytes.byteLength},'/upload-part');
        if(signed.status==='stored'){await setRecord(c,cfg,book,'stored');return;}
        const url=r2Url(signed.url,cfg.userId,key);
        if(!url.searchParams.get('uploadId')||url.searchParams.get('partNumber')!==String(partNumber))throw fail('invalid_signed_url');
        let etag;
        for(let attempt=0;attempt<3&&!etag;attempt++){
          try{
            if(!await eligible(c,cfg,book,key))throw fail('cancelled');
            const uploaded=await fetcher(url.href,{method:'PUT',body:bytes,credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(120000)});
            if(uploaded.ok)etag=uploaded.headers.get('etag');
          }catch(e){if(e.code==='cancelled')throw e;}
        }
        if(!etag)throw fail('upload_failed');
        parts.push({partNumber,etag:etag.replace(/^"|"$/g,'')});size+=bytes.byteLength;
      }
      if(!await eligible(c,cfg,book,key))throw fail('cancelled');
      if((await request(key,c,cfg,'POST',{session,parts,size},'/upload-complete')).status!=='stored')throw fail('archive_not_confirmed');
      session=null;
      await setRecord(c,cfg,book,'stored');
    }catch(error){
      if(['pdf_storage_inactive','sync_mode_inactive'].includes(error.code))onSettingsInvalidated();
      const record=await setRecord(c,cfg,book,'error',error.code==='cancelled'?'transfer_interrupted':error.code);
      if(refusals.has(record?.reason)||record?.retryAt===Number.MAX_SAFE_INTEGER)return 'released';
    }
    finally{
      controller?.abort();
      if(session)await request(key,c,cfg,'POST',{session},'/upload-abort').catch(()=>{});
    }
  }
  async function runBook(c,cfg,book,force=false){
    activeBook={id:book.id,scope:cfg.scope,force,phase:'checking'};
    if(force)pendingRetries.delete(book.id);
    try{
      const key=await libraryKey(cfg.userId,descriptor(book));
      return await process(c,cfg,book,key);
    }finally{activeBook=null;}
  }
  async function drainRetries(retried){
    while(pendingRetries.size){
      const [id,scope]=pendingRetries.entries().next().value;
      // Keep the reservation while asynchronously loading the current record.
      try{
        const cfg=config,c=await credential();
        if(!anyEnabled(cfg)||scope!==cfg.scope||!c||!await active(c,cfg))continue;
        const book=await recordStore.get(id);
        if(!book||!descriptor(book)||!enabledFor(cfg,book))continue;
        pendingRetries.delete(id);retried?.add(id);await runBook(c,cfg,book,true);
      }finally{if(pendingRetries.get(id)===scope)pendingRetries.delete(id);}
    }
  }
  function start(automatic){
    if(running)return running;
    running=(async()=>{
      if(automatic){
        const cfg=config,c=await credential();
        if(anyEnabled(cfg)&&c&&await active(c,cfg)){
          const {books=[],[LIBRARY_KEY]:catalog}=await recordStore.list([LIBRARY_KEY]);
          if(catalog?.userId===cfg.userId&&catalog.mode==='orna_cloud'&&!catalog.consentRequired){
            const {records}=await rawSnapshot();
            const retried=new Set();
            let used=0;
            for(const {book,waiting} of automaticQueue(books,catalog,cfg,records)){
              if(used>=AUTO_SLOTS||!await active(c,cfg))break;
              if(pendingRetries.has(book.id)||retried.has(book.id))continue;
              // A transient failure owns its slot even before the next GET is due.
              if(waiting){used++;continue;}
              const outcome=await runBook(c,cfg,book);
              if(outcome!=='released')used++;
              await drainRetries(retried);
            }
          }
        }
      }
      await drainRetries();
    })().finally(()=>{running=null;if(pendingRetries.size)start(false).catch(()=>{});});
    return running;
  }
  async function sync(){
    if(!config)await serial(async()=>{
      if(config)return;
      const state=await rawSnapshot();
      if(state.scope&&anyEnabled(state))config=restoreConfig(state);
    });
    return anyEnabled(config)||running?start(true):undefined;
  }
  async function retry(id){
    if(typeof id!=='string')return {accepted:false};
    const c=await credential(),state=await snapshot();
    const entry=state.records[id];
    const retryable=entry?.status==='error'||(entry?.status==='stored'&&entry.reason==='pdf_storage_not_entitled');
    if(!c||!anyEnabled(state)||!retryable||pendingRetries.has(id)||(activeBook?.id===id&&(activeBook.force||activeBook.phase!=='checking')))return {accepted:false};
    // A suspended MV3 service worker may have lost the in-memory config.
    // The authenticated status/start endpoints recheck server consent before
    // any source download, even when restoring this scoped local snapshot.
    if(!config)config=restoreConfig(state);
    if(!anyEnabled(config)||config.scope!==state.scope)return {accepted:false};
    pendingRetries.set(id,state.scope);
    start(false).catch(()=>{});
    return {accepted:true};
  }
  // Look up a cold reader after a worker restart through the existing catalog.
  // Recompute the account-scoped key before using any candidate record.
  async function readerBinding(key,id,{opening=false}={}){
    const handoff=opening&&!!id;
    if(!id)id=(await storage.get(LIBRARY_KEY))[LIBRARY_KEY]?.known?.[key]?.bookId;
    if(!id)return null;
    // Take the settled page and cloud preference from one scoped read.
    // Only a fresh opening can consume a pending private grant.
    const values=await storage.get([bookKey(id),ACCOUNT_KEY,...(handoff?[PDF_STORAGE_KEY]:[])]);
    const book=values[bookKey(id)],c=cloudCredential(values[ACCOUNT_KEY]);
    const d=descriptor(book),user=c?.user?.id;
    if(!user||!d||book.id!==id||await libraryKey(user,d)!==key)return null;
    const state=values[PDF_STORAGE_KEY];
    if(handoff&&state?.userId===user&&prefersCloud(state,book)){
      const scope=await credentialScope(c);
      if(scope&&scope===state.scope)return {book,scope};
    }
    return {book};
  }
  async function preferredKey(book){
    const d=descriptor(book);
    if(!d)return null;
    const state=await rawSnapshot();
    return prefersCloud(state,book)?libraryKey(state.userId,d):null;
  }
  async function open(book,{signal,forCover=false}={}){
    const c=await credential();
    if(!c||!descriptor(book))return null;
    const state=await rawSnapshot();
    const usable=state=>enabledFor(state,book)&&(forCover?state.records?.[book.id]?.status==='stored':localPdf(book)||state.preference==='cloud');
    if(!usable(state))return null;
    try{
      const key=await libraryKey(state.userId,descriptor(book));
      const {url,cache_version:version}=await request(key,c,state,'POST',undefined,'/open-direct',signal);
      const u=readUrl(url,state.userId,key);
      const latest=await rawSnapshot();
      if(!cloudReaderPath(u.href)||u.searchParams.has('uploadId')||!sameCredential(await credential(),c)||
         latest.scope!==state.scope||latest.resetVersion!==state.resetVersion||!usable(latest))return null;
      const source={url:u.href,scope:state.scope,key};
      if(typeof version==='string'&&/^[\w-]{43}$/.test(version))source.cacheVersion=version;
      return source;
    }catch(error){if(['pdf_storage_inactive','sync_mode_inactive'].includes(error?.code))onSettingsInvalidated();return null;}
  }
  return {configure,invalidateForReset,snapshot,sync,retry,open,sessionScope,readerBinding,preferredKey};
}
