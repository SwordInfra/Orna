import {promoteReadingStatus} from './reading-status.mjs';
import {entitlementLimits} from './cloud-entitlements.mjs';
import {createRecordStore,bookKey} from './record-store.mjs';
import {LIBRARY_KEY} from './cloud-library.mjs';
import {ACCOUNT_KEY,cloudCredential,sameCredential} from './account-client.mjs';
import {normalizePdfUrl,recordKind} from './core.mjs';
import {validPage,pageProgress,validOperationTime} from './pdf-progress.mjs';

import {CLOUD_KEY,applyReadingReset,validatedReset,resetHeaders} from './reading-reset.mjs';
export {CLOUD_KEY};
const API='https://swordlab.dev/api/orna/v1/';
const keyPattern=/^[A-Za-z0-9_-]{43}$/;
export function cloudPdfUrl(book){
  if(!book?.tracked||book.type==='local'||recordKind(book)!=='pdf')return null;
  const url=normalizePdfUrl(book.url,{allowSuffixlessOnline:true});
  return url&&/^https?:/.test(url)?url:null;
}
export function cloudLocalPdf(book){
  return Boolean(book?.tracked&&recordKind(book)==='pdf'&&book.type==='local'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(book.cloudLocalId||''));
}
const progressIdentity=book=>cloudLocalPdf(book)?'local:'+book.cloudLocalId:cloudPdfUrl(book);
export async function recordKey(userId,book){
  const url=progressIdentity(book);
  if(!url)return null;
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['orna-progress-v1',userId,url])));
  return btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
}
// The storage API returns a cloned identity index on every read. Cache
// identity metadata only, never page objects. Validate the identity snapshot
// before each use so deletion, reconciliation, reorder and duplicate keys cannot
// reuse an outdated index, even without storage change notifications.
function createProgressIndex(){
  let cached;
  function sameIdentity(entry,book){
    return entry.id===book.id&&entry.url===book.url&&entry.tracked===book.tracked&&entry.kind===recordKind(book)&&entry.cloudLocalId===book.cloudLocalId&&entry.type===book.type;
  }
  async function get(userId,books,signal,localEnabled=false){
    signal?.throwIfAborted();
    if(cached?.userId===userId&&cached.localEnabled===localEnabled&&cached.identities.length===books.length&&
      cached.identities.every((entry,i)=>sameIdentity(entry,books[i])))return cached;
    // Reuse hashes for unchanged raw URLs within the same account. Rebuild
    // membership from the current snapshot; never reuse a removed entry.
    const previous=cached?.userId===userId?cached.hashes:new Map();
    const hashes=new Map(),pending=new Map();
    const identities=books.map(book=>({id:book.id,url:book.url,tracked:book.tracked,kind:recordKind(book),type:book.type,cloudLocalId:book.cloudLocalId}));
    const keys=await Promise.all(books.map(book=>{
      const identity=progressIdentity(book);
      if(!identity||cloudLocalPdf(book)&&!localEnabled)return null;
      if(previous.has(identity)){const key=previous.get(identity);hashes.set(identity,key);return key;}
      if(!pending.has(identity))pending.set(identity,recordKey(userId,book).then(key=>{hashes.set(identity,key);return key;}));
      return pending.get(identity);
    }));
    signal?.throwIfAborted();
    const counts=new Map();
    for(const key of keys)if(key)counts.set(key,(counts.get(key)||0)+1);
    const byKey=new Map(),byId=new Map();
    for(let i=0;i<keys.length;i++){
      const key=keys[i];if(!key||counts.get(key)!==1)continue;
      const entry={key,id:identities[i].id,position:i};
      byKey.set(key,entry);
      if(!byId.has(entry.id))byId.set(entry.id,[]);
      byId.get(entry.id).push(entry);
    }
    return cached={userId,localEnabled,identities,hashes,byKey,byId,sorted:null};
  }
  const compare=(a,b)=>a.key.localeCompare(b.key);
  function select(index,ids){
    if(ids===undefined)return index.sorted??=Array.from(index.byKey.values()).sort(compare);
    const entries=[];
    for(const id of new Set(ids))entries.push(...(index.byId.get(id)||[]));
    // Preserve the existing deterministic order for multi-record batches,
    // without sorting the entire catalog for a single selected book.
    return entries.length>1?entries.sort(compare):entries;
  }
  return {get,select};
}
function validRemote(r){
  return r&&typeof r.key==='string'&&keyPattern.test(r.key)&&validPage(r.page)&&Number.isSafeInteger(r.revision)&&r.revision>=1&&(r.operation_at==null||validOperationTime(r.operation_at));
}
export function createCloudProgress(browser,fetcher=fetch,{library,pdfStorage,pdfMetadata,cache,onSettingsInvalidated=()=>{},authorizedFetch=(url,opts)=>fetcher(url,opts)}={}){
  const storage=browser.storage.local;
  const records=createRecordStore(storage);
  const progressIndex=createProgressIndex();
  const credential=async()=>{
    const c=(await storage.get(ACCOUNT_KEY))[ACCOUNT_KEY];
    return cloudCredential(c);
  };
  async function request(path,c,body,signal,version){
    signal?.throwIfAborted();
    const res=await authorizedFetch(API+path,{method:body===undefined?'GET':'POST',headers:{...resetHeaders(version),Authorization:'Bearer '+c.token,...(body===undefined?{}:{'Content-Type':'application/json'})},body:body===undefined?undefined:JSON.stringify(body),credentials:'omit',cache:'no-store',redirect:'error',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(10000)]):AbortSignal.timeout(10000)},c);
    signal?.throwIfAborted();
    if(res.status===401)return null;
    if(res.status===400&&path==='library/list'){
      const body=await res.json().catch(()=>null);
      if(body?.error==='invalid_cursor')throw Object.assign(Error('Cloud library cursor is no longer valid'),{code:'invalid_cursor'});
    }
    if(res.status===403&&path.startsWith('library/')){
      const body=await res.json();if(body.error==='library_consent_required')return {consentRequired:true};
    }
    if(res.status===409&&(path.startsWith('progress/')||path.startsWith('library/'))){
      const error=new Error('Cloud mode changed');error.code='mode-changed';throw error;
    }
    if(!res.ok)throw Error('Cloud sync unavailable');
    const result=await res.json();signal?.throwIfAborted();return result;
  }
  async function settings(c,signal){
    if(!c)return null;
    const result=await request('settings',c,undefined,signal);
    if(!result)return null;
    if(typeof result.user_id!=='string'||!result.user_id||typeof result.sync_mode!=='string'||c.user?.id&&c.user.id!==result.user_id)throw Error('Invalid sync settings');
    return result;
  }
  const fresh=(userId,mode,updatedAt)=>({userId,mode,settingsUpdatedAt:updatedAt,deviceId:crypto.randomUUID(),known:{},pending:{},cursor:0});
  async function prepare({attach=false,signal,useCachedSettings=false,cacheOnly=false,selectedId}={}){
    const c=await credential();
    if(!c)return {state:'signed-out'};
    // Cache is account-scoped, not an expiry gate: the independent alarm
    // refreshes settings. A stale snapshot remains usable offline; every
    // progress endpoint independently enforces the authoritative cloud mode.
    if(useCachedSettings&&!attach&&pdfStorage){
      // A targeted pull has no catalog mutations. Read its catalog, settings,
      // index and selected page before the new tab starts competing for I/O.
      const [snapshot,scope]=await Promise.all([
        selectedId?records.readIndex([CLOUD_KEY,bookKey(selectedId),...(library?[LIBRARY_KEY]:[])]):storage.get(CLOUD_KEY),
        pdfStorage.sessionScope()
      ]);
      const cfg=snapshot[CLOUD_KEY];
      if(scope&&!cfg?.readingReset?.clearing&&cfg?.settingsScope===scope&&typeof cfg.mode==='string'&&sameCredential(await credential(),c)){
        signal?.throwIfAborted();
        const state=cfg.mode==='off'?'disabled':Object.hasOwn(providers,cfg.mode)?'enabled':'unsupported';
        return {state,mode:cfg.mode,lastSyncAt:cfg.lastSyncAt||null,cfg,c,userId:cfg.userId,single:selectedId?snapshot:null};
      }
    }
    if(cacheOnly){onSettingsInvalidated();return {state:'unavailable'};}
    const remote=await settings(c,signal);
    if(!remote||!sameCredential(await credential(),c))return {state:'signed-out'};
    const {user_id:userId,sync_mode:mode,updated_at:updatedAt}=remote;
    let cfg=(await storage.get(CLOUD_KEY))[CLOUD_KEY];
    if(cfg&&cfg.userId!==userId&&!attach)return {state:'account-changed',mode};
    const reset=validatedReset(remote,c,cfg?.userId===userId?cfg.readingReset:null);
    if(reset){
      if(cfg&&cfg.userId!==userId)return {state:'account-changed',mode};
      if(cfg?.readingReset?.version!==reset.version){
        cfg={...fresh(userId,mode,updatedAt),readingReset:reset};
        await applyReadingReset({browser,records,cache,pdfStorage,cfg,assertActive:async()=>{
          if(!sameCredential(await credential(),c))throw Error('Account changed during reading reset');
          signal?.throwIfAborted();
        }});
      }
      if(reset.clearing)return {state:'unavailable',mode};
      cfg={...cfg,readingReset:reset};
    }
    if(attach&&mode!=='orna_cloud')return {state:mode==='off'?'disabled':'unsupported',mode};
    if(!cfg||cfg.userId!==userId){
      cfg=fresh(userId,mode,updatedAt);
      await storage.set({[CLOUD_KEY]:cfg});
    }else if(cfg.mode!==mode){
      // Off pauses the same provider; preserve its CAS baseline, exact
      // pending mutation and device ID. A different provider
      // must never inherit those revisions or pending operations.
      const pauseTransition=['off','orna_cloud'].includes(cfg.mode)&&['off','orna_cloud'].includes(mode);
      cfg={...cfg,mode,settingsUpdatedAt:updatedAt,...(pauseTransition?{}:{known:{},pending:{},cursor:0,lastSyncAt:null})};
      await storage.set({[CLOUD_KEY]:cfg});
    }else if(cfg.settingsUpdatedAt!==updatedAt){
      // Product preferences (including the preferred PDF URL) are not a
      // progress-provider transition. Keep the last observed CAS revision.
      cfg={...cfg,settingsUpdatedAt:updatedAt};
      await storage.set({[CLOUD_KEY]:cfg});
    }
    const settingsScope=pdfStorage?await pdfStorage.sessionScope():null;
    if(!sameCredential(await credential(),c))return {state:'signed-out'};
    signal?.throwIfAborted();
    if(pdfStorage)await pdfStorage.configure(remote,c.scope?c:c.token);
    if(!sameCredential(await credential(),c))return {state:'signed-out'};
    const limits=entitlementLimits(remote);
    cfg={...cfg,localEnabled:Object.hasOwn(remote,'local_pdf_progress_sync')?remote.local_pdf_progress_sync===true:remote.sync_local_pdfs===true,onlineArchiveEnabled:remote.store_online_pdfs===true,settingsCheckedAt:Date.now(),settingsScope,...(limits?{entitlementLimits:limits}:{})};
    await storage.set({[CLOUD_KEY]:cfg});
    const state=mode==='off'?'disabled':Object.hasOwn(providers,mode)?'enabled':'unsupported';
    return {state,mode,lastSyncAt:cfg.lastSyncAt||null,cfg,c,userId};
  }
  const publicStatus=({state,mode,lastSyncAt})=>({state,mode,lastSyncAt:lastSyncAt||null});
  const active=async p=>{const cfg=(await storage.get(CLOUD_KEY))[CLOUD_KEY];return sameCredential(await credential(),p.c)&&cfg?.userId===p.userId;};
  const librarySync=(p,options)=>library.sync({userId:p.userId,mode:p.mode,settingsUpdatedAt:p.cfg.settingsUpdatedAt,active:()=>active(p),
    request:(op,body)=>request('library/'+op,p.c,body,options.signal,p.cfg.readingReset?.version),...options});
  const status=async(signal,{refresh=false}={})=>{
    const p=await prepare({signal,useCachedSettings:!refresh});
    if(library&&p.userId&&p.state==='disabled')await librarySync(p,{signal});
    const catalog=library&&p.state==='enabled'?await library.status(p.userId):{};
    if(catalog.accountChanged)return {state:'account-changed',mode:p.mode,lastSyncAt:null};
    return {...publicStatus(p),...(catalog.consentRequired!==undefined?{consentRequired:catalog.consentRequired}:{}),lastSyncAt:Math.max(p.lastSyncAt||0,catalog.lastSyncAt||0)||null};
  };
  const attach=async()=>{
    const p=await prepare({attach:true});
    if(!library||p.state!=='enabled')return publicStatus(p);
    return runSync(p,{all:true,attach:true});
  };
  // Provider adapters implement the same sync contract. Never fall back to
  // Orna Cloud for an unknown provider or an unavailable settings service.
  const providers=Object.freeze({orna_cloud:syncOrnaCloud});
  async function sync(options={}){
    const selectedId=options.pullOnly&&options.bookIds?.length===1?options.bookIds[0]:undefined;
    const prepared=await prepare({signal:options.signal,useCachedSettings:!options.refreshSettings,cacheOnly:(options.pullOnly||options.catalogOnly)&&!!pdfStorage,selectedId});
    if(prepared.state!=='enabled'){
      if(library&&!options.catalogOnly&&prepared.userId&&prepared.state==='disabled')await librarySync(prepared,options);
      return publicStatus(prepared);
    }
    return runSync(prepared,options);
  }
  async function runSync(prepared,{bookIds,signal,all=false,consent=false,attach=false,pullOnly=false,catalogOnly=false,onCatalogReady}={}){
    try{
      let catalog={},quotaError=null;
      if(library&&bookIds===undefined){
        try{catalog=await librarySync(prepared,{signal,consent,attach});}
        catch(error){
          if(error?.code!=='record_quota_exceeded')throw error;
          quotaError=error;catalog=await library.status(prepared.userId);
        }
        if(catalog.accountChanged)return {state:'account-changed',mode:prepared.mode};
        if(catalogOnly){
          if(quotaError)throw quotaError;
          return publicStatus(prepared);
        }
        if(pdfStorage&&!catalog.consentRequired)void pdfStorage.sync().catch(()=>{});
        if(pdfMetadata&&!catalog.consentRequired)void pdfMetadata.sync().catch(()=>{});
      }else if(library){
        const status=await library.status(prepared.userId,prepared.single);
        if(status.accountChanged)return {state:'account-changed',mode:prepared.mode};
        catalog=status;
      }
      // Navigation can start once the signed-in catalog is resolved. Only
      // the progress request needs the duplicate check and selected page.
      onCatalogReady?.();
      const progress=await providers[prepared.mode]({...prepared,bookIds,signal,all,pullOnly,localAllowed:!library||catalog.consentRequired===false});
      if(progress.state!=='enabled')return {...progress,mode:prepared.mode};
      if(quotaError)throw quotaError;
      return {...progress,mode:prepared.mode,
        ...(catalog.consentRequired!==undefined?{consentRequired:catalog.consentRequired}:{}),
        lastSyncAt:Math.max(progress.lastSyncAt||0,catalog.lastSyncAt||0)||null,
        batchSize:(progress.batchSize||0)+(catalog.batchSize||0)};
    }
    catch(error){
      if(error.code==='signed-out')return {state:'signed-out'};
      if(error.code!=='mode-changed')throw error;
      const cfg=(await storage.get(CLOUD_KEY))[CLOUD_KEY];
      if(cfg?.userId===prepared.userId&&sameCredential(await credential(),prepared.c)){
        await storage.set({[CLOUD_KEY]:{...cfg,mode:null,known:{},pending:{},cursor:0,lastSyncAt:null}});
        onSettingsInvalidated();
      }
      return {state:'mode-changed',mode:prepared.mode};
    }
  }
  // Caller serializes all library and sync mutations using the background queue.
  async function syncOrnaCloud({cfg,c,userId,bookIds,signal,all=false,pullOnly=false,localAllowed=false,single}){
    // Opening a single book needs both membership (including duplicate
    // detection) and the page. Read them from one storage snapshot.
    if(!single&&pullOnly&&bookIds?.length===1)single=await records.readIndex([bookKey(bookIds[0])]);
    const identities=single?.index??await records.identities();
    const index=await progressIndex.get(userId,identities,signal,cfg.localEnabled===true&&localAllowed);
    if(!index.byKey.size)return {state:'enabled',lastSyncAt:cfg.lastSyncAt||null,batchSize:0};
    const targets=bookIds!==undefined;
    const selected=progressIndex.select(index,bookIds);
    if(all&&!targets){
      let batchSize=0,lastSyncAt=cfg.lastSyncAt||null;
      // Keep each request bounded, but reconcile the entire library on a
      // user-visible refresh. Commit each successful batch before the next.
      for(let i=0;i<selected.length;i+=20){
        const result=await syncOrnaCloud({cfg,c,userId,bookIds:selected.slice(i,i+20).map(e=>e.id),signal,pullOnly,localAllowed});
        if(result.state!=='enabled')return result;
        batchSize+=result.batchSize;
        lastSyncAt=result.lastSyncAt;
        cfg=(await storage.get(CLOUD_KEY))[CLOUD_KEY];
        if(!cfg||cfg.userId!==userId)return {state:'signed-out'};
      }
      return {state:'enabled',lastSyncAt,batchSize};
    }
    const start=(cfg.cursor||0)%index.byKey.size;
    const chosen=targets?selected.slice(0,20):selected.slice(start,start+20);
    const books=single?[single[bookKey(bookIds[0])]]:await records.getMany(chosen.map(e=>e.id));
    const byId=new Map(books.filter(Boolean).map(b=>[b.id,b]));
    const batch=chosen.filter(e=>{const b=byId.get(e.id),i=identities[e.position];return b?.tracked&&b.url===i.url&&recordKind(b)===recordKind(i)&&b.cloudLocalId===i.cloudLocalId;}).map(e=>({book:byId.get(e.id),key:e.key}));
    if(!batch.length)return {state:'enabled',lastSyncAt:cfg.lastSyncAt||null,batchSize:0};
    const active=async()=>{
      const {[CLOUD_KEY]:current,[ACCOUNT_KEY]:account}=await storage.get([CLOUD_KEY,ACCOUNT_KEY]);
      return sameCredential(cloudCredential(account),c)&&current?.userId===userId;
    };
    if(!await active())return {state:'signed-out'};
    const pulled=await request('progress/pull',c,{keys:batch.map(e=>e.key)},signal,cfg.readingReset?.version);
    if(!pulled)return {state:'signed-out'};
    if(!Array.isArray(pulled.records)||pulled.records.some(r=>!validRemote(r)||!batch.some(e=>e.key===r.key))||new Set(pulled.records.map(r=>r.key)).size!==pulled.records.length)throw Error('Invalid cloud response');
    const remote=new Map(pulled.records.map(r=>[r.key,r])),known=Object.fromEntries(Object.entries(cfg.known||{}).filter(([key,value])=>{const entry=index.byKey.get(key);return entry&&entry.id===value?.bookId;}));
    // Persist exact CAS mutations before sending. A lost response may mean
    // the server committed our old page; distinguish that acknowledgement
    // from a competing device's revision so subsequent reading is preserved.
    const pending=Object.fromEntries(Object.entries(cfg.pending||{}).filter(([key,value])=>index.byKey.get(key)?.id===value?.bookId));
    const replacements=new Map(), changes=[];
    const localTime=book=>book.progress?.operationAt;
    const comparable=(book,r)=>validOperationTime(localTime(book))&&validOperationTime(r?.operation_at);
    const newer=(book,r)=>comparable(book,r)&&localTime(book)>r.operation_at;
    const acknowledge=(entry,r)=>{
      known[entry.key]={bookId:entry.book.id,page:r.page,revision:r.revision,checkedAt:Date.now()};
      delete pending[entry.key];
    };
    const accept=(entry,r)=>{
      const {book}=entry;
      // A pull is not a reading action. Keep the remote operation time
      // (or unknown for old rows), never the time we downloaded it.
      const {operationAt:ignored,...base}=pageProgress(book.progress,r.page);
      const progress={...base,...(validOperationTime(r.operation_at)?{operationAt:r.operation_at}:{})};
      const differentPage=book.progress?.page!==r.page;
      const differentTime=book.progress?.operationAt!==progress.operationAt;
      if(differentPage||differentTime){
        replacements.set(book.id,promoteReadingStatus({...book,progress},book));
      }
      acknowledge(entry,r);
    };
    for(const entry of batch){
      const {book,key}=entry,r=remote.get(key),page=book.progress?.page;
      let previous=known[key],queued=pending[key];
      if(r&&queued&&r.device_id===queued.device_id&&r.mutation_id===queued.mutation_id&&
         r.revision===queued.base_revision+1&&r.page===queued.page&&(r.operation_at??null)===(queued.operation_at??null)){
        // Acknowledge only the exact operation. Do not apply its page to
        // the book: the user may have continued reading while offline.
        previous=known[key]={bookId:book.id,page:r.page,revision:r.revision,checkedAt:Date.now()};
        delete pending[key];queued=undefined;
      }
      // Compare actual reading observations in UTC, not the order requests
      // arrived. A committed operation wins ties. Unknown timestamps use
      // the pre-existing revision policy; never invent a historical time.
      const remoteChanged=r&&(!previous||previous.revision!==r.revision||previous.page!==r.page);
      const localNewer=newer(book,r);
      if(r&&!localNewer&&(remoteChanged||!validPage(page)||page===r.page||comparable(book,r))){
        accept(entry,r);continue;
      }
      if(!validPage(page)){if(!r)known[key]={bookId:book.id,page:null,revision:0,checkedAt:Date.now()};delete pending[key];continue;}
      if(pullOnly){
        known[key]={bookId:book.id,page:r?.page??null,revision:r?.revision||0,checkedAt:Date.now()};
        continue;
      }
      const base_revision=r?.revision||0;
      const operation_at=validOperationTime(localTime(book))?localTime(book):undefined;
      const change={key,page,base_revision,device_id:cfg.deviceId,...(operation_at===undefined?{}:{operation_at}),
        mutation_id:queued?.page===page&&queued.base_revision===base_revision&&queued.device_id===cfg.deviceId&&queued.operation_at===operation_at?queued.mutation_id:crypto.randomUUID()};
      pending[key]={...change,bookId:book.id};
      changes.push(change);
    }
    if(changes.length){
      if(!await active())return {state:'signed-out'};
      signal?.throwIfAborted();
      // Commit the observed baseline and outgoing mutations atomically.
      // This is also the recovery state if the worker is suspended during
      // the request. Remote book replacements are committed with the baseline
      // only after the response; keep their original baselines until then.
      const durableKnown={...cfg.known};
      for(const change of changes)if(known[change.key])durableKnown[change.key]=known[change.key];
      const durablePending={...cfg.pending};
      for(const change of changes)durablePending[change.key]=pending[change.key];
      await storage.set({[CLOUD_KEY]:{...cfg,known:durableKnown,pending:durablePending}});
      const pushed=await request('progress/push',c,{changes},signal,cfg.readingReset?.version);
      if(!pushed)return {state:'signed-out'};
      if(!Array.isArray(pushed.results)||pushed.results.length!==changes.length||new Set(pushed.results.map(r=>r.key)).size!==changes.length)throw Error('Invalid cloud response');
      for(const result of pushed.results){
        const entry=batch.find(e=>e.key===result.key);
        if(!entry||!changes.some(c=>c.key===result.key)||!['applied','conflict','quota'].includes(result.status))throw Error('Invalid cloud response');
        if(result.status==='quota')throw Error('Cloud progress quota reached');
        if(!validRemote(result.record)||result.record.key!==result.key)throw Error('Invalid cloud response');
        if(result.status==='conflict'&&newer(entry.book,result.record)){
          // Rebase only a genuinely newer observation, not a stale retry.
          // The next automatic sync sends it with the confirmed CAS base.
          acknowledge(entry,result.record);
        }else accept(entry,result.record);
      }
    }
    if(!await active())return {state:'signed-out'};
    signal?.throwIfAborted();
    // Opening the same page still pulls and checks the server revision.
    // Avoid rewriting the entire sync state for timestamps alone. Never
    // skip a new baseline, a pending acknowledgement or catalog cleanup.
    if(single&&!replacements.size){
      const {key}=batch[0],before=cfg.known?.[key],after=known[key];
      if(before&&after&&before.bookId===after.bookId&&before.page===after.page&&before.revision===after.revision&&
         !cfg.pending?.[key]&&Object.keys(known).length===Object.keys(cfg.known).length&&
         Object.keys(pending).length===Object.keys(cfg.pending??{}).length){
        return {state:'enabled',lastSyncAt:cfg.lastSyncAt||null,batchSize:1};
      }
    }
    const lastSyncAt=Date.now();
    await storage.set({[CLOUD_KEY]:{...cfg,known,pending,cursor:targets?cfg.cursor:(start+batch.length)%index.byKey.size,lastSyncAt},...Object.fromEntries([...replacements].map(([id,book])=>[bookKey(id),book]))});
    return {state:'enabled',lastSyncAt,batchSize:batch.length};
  }
  return {status,refreshSettings:signal=>status(signal,{refresh:true}),attach,sync};
}
