import {createRecordStore,identity} from './record-store.mjs';
// Account-scoped catalog sync. All storage writes are serialized by the caller.
import {ACCOUNT_KEY,storedCredential} from './account-client.mjs';
import {recordKind,normalizePdfUrl,normalizeWebUrl} from './core.mjs';
import {getReadingStatus} from './reading-status.mjs';

export const LIBRARY_KEY='ornaCloudLibraryV1';
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(x);
const keyPattern=/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const counter=n=>Number.isSafeInteger(n)&&n>=0;
const encoder=new TextEncoder();
const clean=(v,max)=>typeof v==='string'?v.trim().replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,max).trim():'';
const categoryId=id=>uuid(id)?id:null;
// A source path identifies the saved document, not the current device's
// association. Keep the canonical cloud source independently of an existing device path.
function localSource(raw){
  const url=normalizePdfUrl(raw);
  if(!url||!url.startsWith('file:')||url.length>4096)return null;
  const parsed=new URL(url);
  if(parsed.search||/[\u0000-\u001f\u007f]/.test(decodeURIComponent(parsed.pathname)))return null;
  return url;
}
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const editableFields=p=>p?.kind==='category'?['name']:p?.kind==='record'?['title','category_id','reading_status']:[];
const validTime=t=>Number.isSafeInteger(t)&&t>0;
export const catalogReadAt=book=>validTime(book.lastReadAt)?book.lastReadAt:undefined;
const createdAfter=(p,time)=>p?.kind==='record'&&validTime(time)&&p.created_at>time;
function fieldTimes(p,t){
  return Object.fromEntries(editableFields(p).filter(k=>validTime(t?.[k])).map(k=>[k,t[k]]));
}
function withTimes(item,times){
  const next={...item};
  if(Object.keys(times).length)next.libraryFieldTimes=times;
  else delete next.libraryFieldTimes;
  return next;
}
// Only actual local metadata mutations get timestamps. Sync/download and
// unrelated PDF, cover and browsing-statistics updates never stamp fields.
export function stampRecordFields(next,previous,now=Date.now()){
  const before=previous&&{title:previous.title,category_id:previous.shelfId,reading_status:getReadingStatus(previous)};
  const after={title:next.title,category_id:next.shelfId,reading_status:getReadingStatus(next)};
  const times={...next.libraryFieldTimes};
  let changed=false;
  for(const key of Object.keys(after))if(!before||before[key]!==after[key]){
    times[key]=!previous&&key==='reading_status'&&validTime(next.firstOpenedAt)?next.firstOpenedAt:now;changed=true;
  }
  return changed?withTimes(next,times):next;
}
export function stampCategoryName(next,previous,now=Date.now()){
  return previous?.name===next.name?next:withTimes(next,{name:now});
}
export function stampRecordChanges(books,previous,now=Date.now()){
  const old=new Map(previous.map(b=>[b.id,b]));
  return books.map(b=>stampRecordFields(b,old.get(b.id),now));
}

function identityParts(p){
  const type=p.kind==='category'?'category':p.source;
  const id=p.kind==='category'?p.id:type==='local_pdf'?p.local_id:p.url;
  return [type,id];
}
export async function libraryKey(user,p){
  const hash=await crypto.subtle.digest('SHA-256',encoder.encode(JSON.stringify(['orna-library-v1',user,...identityParts(p)])));
  return btoa(String.fromCharCode(...new Uint8Array(hash))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
}
export function payload(book){
  if(!book.tracked)return null;
  const source=recordKind(book)==='web'?'web':book.type==='local'?'local_pdf':'online_pdf';
  const url=source==='local_pdf'?localSource(book.cloudSourceUrl)||localSource(book.url):source==='web'?normalizeWebUrl(book.url):normalizePdfUrl(book.url,{allowSuffixlessOnline:true});
  if(source!=='local_pdf'&&(!url||!/^https?:/.test(url)||url.length>4096))return null;
  const local_id=source==='local_pdf'?(book.cloudLocalId||book.id):null;
  if(source==='local_pdf'&&!uuid(local_id))return null;
  return {kind:'record',source,url,local_id,content_hash:source==='local_pdf'&&keyPattern.test(book.contentHash||'')?book.contentHash:null,
    title:clean(book.title,1024)||'Untitled',category_id:categoryId(book.shelfId),reading_status:getReadingStatus(book),
    created_at:counter(book.firstOpenedAt)?book.firstOpenedAt:0};
}
const categoryPayload=shelf=>uuid(shelf.id)&&clean(shelf.name,128)?{kind:'category',id:shelf.id,name:clean(shelf.name,128)}:null;
function canonical(p){
  if(p===null)return null;
  if(p?.kind==='category'){
    if(Object.keys(p).length!==3||!uuid(p.id)||!p.name||clean(p.name,128)!==p.name)throw Error('Invalid library category');
    return {kind:'category',id:p.id,name:p.name};
  }
  if(!p||Object.keys(p).length!==9||p.kind!=='record'||!['web','online_pdf','local_pdf'].includes(p.source)||!p.title||clean(p.title,1024)!==p.title||!['unread','reading','finished'].includes(p.reading_status)||!counter(p.created_at)||!(p.category_id===null||uuid(p.category_id)))throw Error('Invalid library record');
  if(p.source==='local_pdf'){
    if((p.url!==null&&localSource(p.url)!==p.url)||!uuid(p.local_id)||!(p.content_hash===null||keyPattern.test(p.content_hash)))throw Error('Invalid local PDF');
  }else{
    const url=p.source==='web'?normalizeWebUrl(p.url):normalizePdfUrl(p.url,{allowSuffixlessOnline:true});
    if(!url||url!==p.url||!/^https?:/.test(url)||url.length>4096||p.local_id!==null||p.content_hash!==null)throw Error('Invalid library URL');
  }
  return {kind:'record',source:p.source,url:p.url,local_id:p.local_id,content_hash:p.content_hash,title:p.title,category_id:p.category_id,reading_status:p.reading_status,created_at:p.created_at};
}
// A key identifies a source, not its editable fields. Only seed the cache
// from a previously validated account baseline, never from an incoming row.
function keyResolver(user,known={}){
  const cache=new Map();
  const token=p=>JSON.stringify(identityParts(p));
  for(const key in known){
    const row=known[key];
    if(row?.payload&&row.key===key)cache.set(token(row.payload),key);
  }
  return async p=>{
    const id=token(p);
    // Share in-flight identity checks within a page.
    if(!cache.has(id))cache.set(id,libraryKey(user,p));
    return cache.get(id);
  };
}
async function validateRow(keyFor,row){
  if(!row||!keyPattern.test(row.key)||!counter(row.revision)||!row.revision||!counter(row.sequence)||!row.sequence||!uuid(row.mutation_id)||!counter(row.updated_at))throw Error('Invalid library response');
  const p=canonical(row.payload);
  if(row.deleted_at!==undefined&&(p!==null||!validTime(row.deleted_at)))throw Error('Invalid library deletion time');
  if(row.last_read_at!==undefined&&(p?.kind!=='record'||!validTime(row.last_read_at)))throw Error('Invalid library reading time');
  const rawTimes=row.field_times;
  if(rawTimes!=null&&(!p||typeof rawTimes!=='object'||Array.isArray(rawTimes)||
    Object.entries(rawTimes).some(([k,v])=>!editableFields(p).includes(k)||!validTime(v))))throw Error('Invalid library field times');
  if(p&&await keyFor(p)!==row.key)throw Error('Invalid library identity');
  const m=row.pdf_metadata;
  if(m!==undefined&&(!p||p.kind!=='record'||p.source==='web'||!m||
    !(m.page_count===null||Number.isSafeInteger(m.page_count)&&m.page_count>0&&m.page_count<=10000000)||
    !(m.cover_id===null||uuid(m.cover_id))))throw Error('Invalid PDF metadata');
  return {...row,payload:p,field_times:fieldTimes(p,rawTimes)};
}
async function entries(keyFor,books,shelves){
  const map=new Map();
  for(const shelf of shelves){
    const p=categoryPayload(shelf);if(p)map.set(await keyFor(p),{payload:p,id:shelf.id,times:fieldTimes(p,shelf.libraryFieldTimes)});
  }
  for(const book of books){
    const p=payload(book);if(!p)continue;
    const key=await keyFor(p);
    if(!map.has(key))map.set(key,{payload:p,id:book.id,times:fieldTimes(p,book.libraryFieldTimes),lastReadAt:catalogReadAt(book)});
  }
  return map;
}
function matches(entry,row){
  if(!row)return false;
  if(!entry)return row.payload===null;
  return entry.lastReadAt===row.last_read_at&&equal(entry.payload,row.payload)&&equal(entry.times,fieldTimes(entry.payload,row.field_times));
}
const pauseMode=mode=>mode==='off'||mode==='orna_cloud';
const fresh=userId=>({userId,mode:'orna_cloud',cursor:0,known:{},deletes:{},pending:{},consentRequired:false});
export function createCloudLibrary(storage){
  const records=createRecordStore(storage);
  async function deletionPatch({books=[],shelves=[],now=Date.now()}){
    const saved=(await storage.get([LIBRARY_KEY,ACCOUNT_KEY,'ornaCloudProgressV1']));
    const state=saved[LIBRARY_KEY],credential=saved[ACCOUNT_KEY];
    const cfg=saved.ornaCloudProgressV1;
    if(cfg&&(!pauseMode(cfg.mode)||cfg.userId!==state?.userId))return {};
    if(!state||!pauseMode(state.mode)||state.consentRequired||!storedCredential(credential)||credential.user&&credential.user.id!==state.userId)return {};
    const deletes={...state.deletes};
    for(const [key] of await entries(keyResolver(state.userId,state.known),books,shelves)){
      const row=state.known[key];
      const pending=state.pending?.[key];
      if(pending?.payload)deletes[key]={revision:pending.base_revision+1,afterMutation:pending.mutation_id,mutation_id:crypto.randomUUID(),deleted_at:now};
      else deletes[key]={revision:row?.revision||0,mutation_id:crypto.randomUUID(),deleted_at:now};
    }
    return {[LIBRARY_KEY]:{...state,deletes}};
  }
  async function sync({userId,mode,settingsUpdatedAt,active,request,consent=false,attach=false,signal}){
    const check=async()=>{
      signal?.throwIfAborted();
      if(!await active())throw Object.assign(Error('Account changed'),{code:'signed-out'});
      signal?.throwIfAborted();
    };
    const call=async(op,body)=>{await check();const result=await request(op,body);await check();if(!result)throw Object.assign(Error('Signed out'),{code:'signed-out'});return result;};
    const checkpoint=mode==='orna_cloud'?await storage.catalogCheckpoint?.():null;
    let revision=checkpoint?.libraryRevision;
    let incremental=!consent&&!attach&&checkpoint?.userId===userId&&counter(checkpoint?.cursor)&&
      checkpoint.settingsUpdatedAt===settingsUpdatedAt&&counter(checkpoint.syncedRevision)&&
      checkpoint.syncedRevision<=revision&&Array.isArray(checkpoint.dirtyIds)&&
      (checkpoint.syncedRevision===revision)===(checkpoint.dirtyIds.length===0);
    const readState=async()=>(await storage.get(LIBRARY_KEY))[LIBRARY_KEY];
    let state=incremental?checkpoint:await readState();
    let replaceBaseline=!!state&&state.userId!==userId;
    if(replaceBaseline&&!attach)return {accountChanged:true};
    if(mode!=='orna_cloud'){
      if(state&&state.userId===userId&&(state.mode!==mode||state.settingsUpdatedAt!==settingsUpdatedAt)&&await active())await storage.set({[LIBRARY_KEY]:{...state,mode,settingsUpdatedAt,...(pauseMode(state.mode)&&pauseMode(mode)?{}:{deletes:{},pending:{}})}});
      return {};
    }
    if(!state||state.userId!==userId)state=fresh(userId);
    if(consent){const result=await call('consent',{version:1});if(result.version!==1)throw Error('Invalid consent response');}
    // Probe with just the durable cursor. A worker restart must not force a
    // catalog read when both peers are clean.
    let page;
    try{page=await call('list',{after:state.cursor});}
    catch(error){
      if(error.code!=='invalid_cursor'||state.cursor===0)throw error;
      incremental=false;
      replaceBaseline=true;
      state=fresh(userId);
      page=await call('list',{after:0});
    }
    if(incremental){
      if(!equal(checkpoint,await storage.catalogCheckpoint()))throw Error('Library revision changed');
      if(!page.consentRequired&&page.has_more===false&&page.next_cursor===checkpoint.cursor&&
        Array.isArray(page.records)&&!page.records.length&&revision===checkpoint.syncedRevision&&checkpoint.readTimesSupported&&
        !(page.pdf_metadata_supported===true&&!checkpoint.metadataSupported)){
        await check();
        return {consentRequired:false,batchSize:1,lastSyncAt:Date.now()};
      }
      state=await readState();
      if(state?.userId!==userId||state.cursor!==checkpoint.cursor)throw Error('Library revision changed');
    }
    state={...state,mode,settingsUpdatedAt,known:{...state.known},deletes:{...state.deletes},pending:{...state.pending}};
    const save=async({books:next,...patch}={},synced=false)=>{
      const options=checkpoint?{expectedLibraryRevision:revision,synced}:undefined;
      const values={...patch,[LIBRARY_KEY]:state};
      await check();
      if(!next){revision=await storage.set(values,options);return;}
      // A conflict may delete a dirty book. Never replace the membership
      // array with a partial snapshot, even during conflict recovery.
      if(subset&&!equal(next.map(identity),persistedBooks.map(identity))){
        const all=(await records.list()).books,changed=new Map(next.map(b=>[b.id,b]));
        const touched=new Set(persistedBooks.map(b=>b.id));
        const merged=all.flatMap(b=>touched.has(b.id)?changed.get(b.id)??[]:b);
        await check();
        revision=await records.replace(merged,values,all,options);
      }else revision=await records.replace(next,values,persistedBooks,options);
      persistedBooks=next;
    };
    if(page.consentRequired){state.consentRequired=true;await save();return {consentRequired:true};}
    state.consentRequired=false;
    state.readTimesSupported=true;
    if(page.pdf_metadata_supported===true&&!state.metadataSupported){
      // Replay on metadata support upgrades without losing pending edits.
      incremental=false;
      if(state.cursor>0){replaceBaseline=true;state.cursor=0;page=await call('list',{after:0});}
      state.metadataSupported=true;
    }
    const keyFor=keyResolver(userId,state.known);
    // Only patch known, independently addressable records. Membership and
    // category changes, a replay or ambiguous identities use reconciliation.
    let subset=incremental&&page.has_more===false&&Array.isArray(page.records)&&
      page.records.every(r=>r?.payload?.kind==='record'&&state.known[r.key]?.bookId);
    let books,shelves;
    if(subset){
      // An older worker could have stored the server timestamp in its
      // baseline and advanced the cursor without projecting it onto a book.
      const upgrade=checkpoint.readTimesSupported?[]:Object.values(state.known)
        .filter(row=>row?.bookId&&validTime(row.last_read_at)).map(row=>row.bookId);
      const ids=[...new Set([...checkpoint.dirtyIds,...upgrade,...page.records.map(r=>state.known[r.key].bookId)])];
      books=await records.getMany(ids);
      shelves=await records.shelves();
      if(books.length!==ids.length||books.some(b=>b.type==='local'&&!uuid(b.cloudLocalId)))subset=false;
      // A re-enrollment under a different local ID needs full lifecycle checks.
      if(subset)for(const book of books){
        const p=payload(book),old=p&&state.known[await keyFor(p)];
        if(!p||old&&old.bookId!==book.id){subset=false;break;}
      }
    }
    if(!subset)({books=[],shelves=[]}=await records.list(['shelves']));
    let persistedBooks=books;
    // Migrate legacy custom IDs once, preserving relationships and local book IDs.
    const remap=new Map();
    shelves=shelves.map(s=>{
      if(s.id==='reading'||uuid(s.id))return s;
      const id=crypto.randomUUID();remap.set(s.id,id);return {...s,id};
    });
    if(!shelves.some(s=>s.id==='reading'))shelves.unshift({id:'reading',name:'未分类'});
    books=books.map(b=>{
      let next=remap.has(b.shelfId)?{...b,shelfId:remap.get(b.shelfId)}:b;
      if(b.type==='local'&&!uuid(b.cloudLocalId))next={...next,cloudLocalId:uuid(b.id)?b.id:crypto.randomUUID()};
      return next;
    });
    if(books.some((b,i)=>b!==persistedBooks[i]))replaceBaseline=true;
    const project=()=>entries(keyFor,books,subset?[]:shelves);
    let local=await project(),reindex=false;
    const apply=(row,{mergeLocal=false}={})=>{
      const previous=state.known[row.key],existing=local.get(row.key);
      let p=row.payload,times=fieldTimes(p,row.field_times);
      // Compare independently observed field operations, including edits
      // that returned a field to its previous value. With unknown historical
      // times retain the original baseline-based independent-edit policy.
      if(mergeLocal&&p&&existing?.payload?.kind===p.kind){
        const baseline=previous?.payload,localPayload=existing.payload;
        p={...p};
        for(const field of editableFields(p)){
          const localAt=existing.times[field],remoteAt=times[field];
          const localWins=validTime(localAt)&&validTime(remoteAt)?localAt>remoteAt:
            baseline?.kind===p.kind&&equal(p[field],baseline[field])&&!equal(localPayload[field],baseline[field]);
          if(localWins){
            p[field]=localPayload[field];
            if(validTime(localAt))times[field]=localAt;else delete times[field];
          }
        }
      }
      if(p===null){
        const old=existing?.payload||previous?.payload;
        if(old?.kind==='category'){
          reindex=true;
          const id=old.id;shelves=shelves.filter(s=>s.id!==id);
          books=books.map(b=>b.shelfId===id?withTimes({...b,shelfId:'reading'},Object.fromEntries(Object.entries(b.libraryFieldTimes||{}).filter(([k])=>k!=='category_id'))):b);
        }else if(existing){books=books.filter(b=>b.id!==existing.id);reindex=true;}
        local.delete(row.key);
      }else if(p.kind==='category'){
        const old=shelves.find(s=>s.id===p.id);
        shelves=old?shelves.map(s=>s.id===p.id?withTimes({...s,name:p.name},times):s):[...shelves,withTimes({id:p.id,name:p.name},times)];
        local.set(row.key,{id:p.id,payload:p,times});
      }else{
        const prior=existing&&books.find(b=>b.id===existing.id);
        // A newer enrollment supersedes the old reading evidence, including
        // page operations from a peer that was offline during the deletion.
        const old=!mergeLocal&&prior?.firstOpenedAt<p.created_at?undefined:prior;
        const id=prior?.id||crypto.randomUUID();
        const next={...(old||{id,tracked:true,firstOpenedAt:p.created_at,lastOpenedAt:p.created_at,readSeconds:0}),
          title:p.title,kind:p.source==='web'?'web':'pdf',type:p.source==='local_pdf'?'local':'online',
          url:p.source==='local_pdf'?(prior?.url||p.url||''):p.url,shelfId:p.category_id||'reading',readingStatus:p.reading_status,firstOpenedAt:p.created_at};
        const localAt=existing?.payload.created_at===p.created_at?existing.lastReadAt:undefined;
        const lastReadAt=Math.max(localAt??0,row.last_read_at??0);
        if(lastReadAt)next.lastReadAt=lastReadAt;
        else delete next.lastReadAt;
        if(p.source==='local_pdf'){next.cloudLocalId=p.local_id;if(p.url)next.cloudSourceUrl=p.url;else delete next.cloudSourceUrl;if(p.content_hash)next.contentHash=p.content_hash;}
        if(p.reading_status!=='finished')delete next.finishedAt;
        if(p.reading_status!=='unread')delete next.readingStatusReset;
        else if(validTime(times.reading_status)&&times.reading_status!==old?.libraryFieldTimes?.reading_status&&
          (previous?.payload?.reading_status&&previous.payload.reading_status!=='unread'||
            validTime(previous?.field_times?.reading_status)&&times.reading_status>previous.field_times.reading_status||
            !old&&times.reading_status>p.created_at)){
          // A later remote reset must not immediately reactivate from older local history.
          next.readingStatusReset={at:times.reading_status,seconds:old?.readSeconds||0};
        }
        const stamped=withTimes(next,times);
        books=prior?books.map(b=>b.id===id?stamped:b):[...books,stamped];
        local.set(row.key,{id,payload:payload(stamped),times,lastReadAt:next.lastReadAt});
      }
    };
    // A server acknowledgement can carry a later time than the request.
    // Restore the same value from the confirmed baseline after an upgrade
    // without reapplying metadata over unsent local edits.
    const restoredReads=new Map();
    function restoreReadTime(entry,row){
      if(!entry||!validTime(row?.last_read_at)||row.last_read_at<=(entry.lastReadAt??0)||
          entry.payload.created_at!==row.payload?.created_at)return;
      entry.lastReadAt=row.last_read_at;
      restoredReads.set(entry.id,entry.lastReadAt);
    }
    function applyRestoredReads(){
      if(!restoredReads.size)return;
      books=books.map(b=>restoredReads.has(b.id)?{...b,lastReadAt:restoredReads.get(b.id)}:b);
      restoredReads.clear();
    }
    // A deletion fences the enrollment, not individual metadata fields.
    // Rebase explicit timed deletes across edits; only a later enrollment
    // can supersede one. Never stamp remote observations with local time.
    const rebaseDelete=(key,intent,revision)=>{
      if(intent.revision!==revision)state.deletes[key]={...intent,revision,mutation_id:crypto.randomUUID()};
    };
    function reconcileLifecycle(row){
      const key=row.key,entry=local.get(key),intent=state.deletes[key],previous=state.known[key];
      if(validTime(intent?.deleted_at)){
        if(createdAfter(entry?.payload,intent.deleted_at)){
          delete state.deletes[key];
          // Preserve an explicit re-enrollment after the local delete,
          // including when its delete acknowledgement was lost.
          if(row.payload?.kind==='record'&&entry.payload.created_at>row.payload.created_at)return true;
          if(row.payload===null&&(!validTime(row.deleted_at)||createdAfter(entry.payload,row.deleted_at)))return true;
          apply(row);
          return true;
        }
        if(createdAfter(row.payload,intent.deleted_at)||
          (row.payload===null&&validTime(row.deleted_at)&&row.deleted_at>=intent.deleted_at)){
          delete state.deletes[key];
          apply(row);
          return true;
        }
        if(entry)apply({...row,payload:null});
        rebaseDelete(key,intent,row.revision);
        return true;
      }
      if(row.payload===null&&validTime(row.deleted_at)){
        if(!createdAfter(entry?.payload,row.deleted_at))apply(row);
        return true;
      }
      // Either side can re-enroll while the other is offline. A device can
      // miss an intervening tombstone, or retry an uncommitted re-enrollment
      // after its local delete intent was resolved. Never merge field edits
      // from an older incarnation into the later enrollment.
      if(row.payload?.kind==='record'&&entry?.payload?.kind==='record'){
        const remoteAt=row.payload.created_at,localAt=entry.payload.created_at;
        const base=previous?.payload;
        const reenrolled=(base?.kind==='record'&&(remoteAt>base.created_at||localAt>base.created_at))||
          (base===null&&validTime(previous.deleted_at));
        if(reenrolled&&localAt!==remoteAt){
          if(remoteAt>localAt)apply(row);
          return true;
        }
      }
      return false;
    }
    function applyMetadata(row){
      const m=row.pdf_metadata;if(!m)return;
      const entry=local.get(row.key);if(!entry)return;
      books=books.map(b=>{
        if(b.id!==entry.id||recordKind(b)!=='pdf')return b;
        const cloudPdfMetadata={userId,pageCount:m.page_count,coverId:m.cover_id};
        const next={...b,cloudPdfMetadata};
        if(m.page_count)next.pdfMetadata={url:b.url,pageCount:m.page_count};
        return equal(b,next)?b:next;
      });
    }
    let count=0;
    while(true){
      if(!Array.isArray(page.records)||page.records.length>20||!counter(page.next_cursor)||page.next_cursor<state.cursor||typeof page.has_more!=='boolean'||(page.has_more&&!page.records.length))throw Error('Invalid library page');
      // For a page of entirely new keys, apply() and applyMetadata() only
      // need the current page. Keep the full key index for conflict detection.
      const after=state.cursor;
      const rows=await Promise.all(page.records.map(raw=>validateRow(keyFor,raw)));
      const appendOnly=checkpoint&&storage.commitCatalogPage&&!subset&&!replaceBaseline&&rows.length&&
        !Object.keys(state.deletes).length&&!Object.keys(state.pending).length&&
        rows.every(r=>r.payload&&!local.has(r.key)&&!state.known[r.key])&&
        new Set(rows.map(r=>r.key)).size===rows.length;
      const prior=appendOnly?books:null;
      if(appendOnly)books=[];
      let cursor=after;
      for(const row of rows){
        if(row.sequence<=cursor||row.sequence>page.next_cursor)throw Error('Invalid library cursor');
        cursor=row.sequence;
        const previous=state.known[row.key],pending=state.pending[row.key],intent=state.deletes[row.key];
        // Sequence survives a Console clear, but the recreated key starts at
        // revision 1 again. A newer sequence with the same revision and
        // mutation ID only refreshes metadata. A push can be ahead of a pull.
        const advances=row.sequence>(previous?.sequence??0);
        if(advances&&(row.revision!==previous?.revision||row.mutation_id!==previous?.mutation_id)){
          // If the server applied our in-flight write, preserve edits made
          // after the request was sent; otherwise the new remote revision wins.
          const own=pending?.mutation_id===row.mutation_id;
          if(!reconcileLifecycle(row)){
            if(!own||(!intent&&matches(local.get(row.key),pending)))apply(row,{mergeLocal:!own&&!intent});
            if(intent&&(!own||pending.payload===null))delete state.deletes[row.key];
          }
          delete state.pending[row.key];
          state.known[row.key]=row;
        }else if(advances){state.known[row.key]=row;}
        if(state.known[row.key]?.sequence===row.sequence)applyMetadata(row);
        count++;
      }
      if(page.next_cursor!==cursor)throw Error('Invalid library cursor');
      state.cursor=cursor;
      // Persist each page and its cursor together; an interrupted worker can resume.
      if(appendOnly){
        const known=Object.fromEntries(rows.map(row=>[row.key,row]));
        await check();
        revision=await storage.commitCatalogPage({expectedLibraryRevision:revision,after,books,shelves,morePages:page.has_more,catalog:{...state,known}});
        prior.push(...books);
        books=persistedBooks=prior;
      }else if(page.records.length){
        await save({books,shelves});
        replaceBaseline=false;
      }
      if(!page.has_more)break;
      // apply() already maintains the key index. Reconcile exceptional
      // membership changes (including historical duplicate keys) at boundaries.
      if(reindex){local=await project();reindex=false;}
      page=await call('list',{after:state.cursor});
    }

    // Missing local storage is never a delete. Reconcile durable intents
    // against the confirmed baseline even when the pull contains no changes.
    if(reindex)local=await project();
    for(const [key,intent] of Object.entries(state.deletes)){
      if(!validTime(intent.deleted_at))continue;
      const row=state.known[key];
      if(row)reconcileLifecycle(row);
      else if(createdAfter(local.get(key)?.payload,intent.deleted_at))delete state.deletes[key];
      else if(local.has(key))apply({key,payload:null});
    }
    if(!subset)for(const row of Object.values(state.known)){
      if(row.payload&&!local.has(row.key)&&!state.deletes[row.key]){apply(row);applyMetadata(row);}
      if(row.payload===null&&validTime(row.deleted_at)&&!createdAfter(local.get(row.key)?.payload,row.deleted_at)&&local.has(row.key))apply(row);
    }
    // A category may have been deleted remotely while records still reference it.
    const shelfIds=new Set(shelves.map(s=>s.id));
    books=books.map(b=>shelfIds.has(b.shelfId)?b:withTimes({...b,shelfId:'reading'},Object.fromEntries(Object.entries(b.libraryFieldTimes||{}).filter(([k])=>k!=='category_id'))));
    local=await project();
    const changes=[];
    for(const [key,entry] of local){
      const previous=state.known[key];
      if(state.deletes[key])delete state.deletes[key]; // explicitly re-added
      restoreReadTime(entry,previous);
      if(matches(entry,previous))continue;
      const pending=state.pending[key];
      changes.push({key,payload:entry.payload,base_revision:previous?.revision||0,
        ...(Object.keys(entry.times).length?{field_times:entry.times}:{}),
        ...(entry.lastReadAt?{last_read_at:entry.lastReadAt}:{}),
        mutation_id:pending&&pending.base_revision===(previous?.revision||0)&&matches(entry,pending)?pending.mutation_id:crypto.randomUUID()});
    }
    applyRestoredReads();
    for(const [key,intent] of Object.entries(state.deletes)){
      const previous=state.known[key];
      if(validTime(intent.deleted_at)){
        if(previous){
          rebaseDelete(key,intent,previous.revision);
          changes.push({key,payload:null,base_revision:previous.revision,mutation_id:state.deletes[key].mutation_id,deleted_at:intent.deleted_at});
        }else{
          // No cloud counterpart after a successful pull: nothing to delete.
          delete state.deletes[key];delete state.pending[key];
        }
        continue;
      }
      if(!previous?.payload||previous.revision!==intent.revision){
        if(previous?.payload&&intent.afterMutation&&state.pending[key]?.mutation_id===intent.afterMutation){
          // The unacknowledged update was not applied; delete the last known revision.
          changes.push({key,payload:null,base_revision:previous.revision,mutation_id:intent.mutation_id});
        }else{delete state.deletes[key];delete state.pending[key];}
        continue;
      }
      changes.push({key,payload:null,base_revision:intent.revision,mutation_id:intent.mutation_id});
    }
    let quotaExceeded=false,conflict=false;
    const rejected={...state.quotaRejected};
    for(let i=0;i<changes.length;){
      const batch=changes.slice(i,i+20);
      i+=batch.length; // A short batch can append retries.
      for(const c of batch)state.pending[c.key]=c;
      // Commit normalized records and durable mutation IDs together before
      // sending. The last acknowledgement can include the final checkpoint.
      await save({books,shelves});
      const response=await call('push',{changes:batch});
      if(!Array.isArray(response.results)||response.results.length!==batch.length||new Set(response.results.map(r=>r.key)).size!==batch.length)throw Error('Invalid library write response');
      for(const result of response.results){
        const change=batch.find(c=>c.key===result.key);
        if(!change||!['applied','conflict','quota'].includes(result.status))throw Error('Invalid library write response');
        if(result.status==='quota'){
          quotaExceeded=true;
          const entry=local.get(change.key);
          if(entry?.payload.kind==='record'&&change.payload)rejected[change.key]={bookId:entry.id,mutationId:change.mutation_id,at:Date.now()};
          continue;
        }
        delete rejected[change.key];
        if(result.status==='conflict')conflict=true;
        if(result.status==='conflict'&&result.record===null&&change.base_revision>0&&
            state.known[change.key]?.revision===change.base_revision){
          // Console clear removes rows but preserves the sequence. Forget only
          // this missing baseline. A delete has converged; an edit gets one
          // create attempt through the usual durable, account-checked path.
          // A tombstone is a real record and still goes through reconciliation.
          delete state.known[change.key];
          delete state.deletes[change.key];
          delete state.pending[change.key];
          if(change.payload)changes.push({...change,base_revision:0,mutation_id:crypto.randomUUID()});
          continue;
        }
        if(!result.record)throw Error('Missing cloud library record');
        const row=await validateRow(keyFor,result.record);
        if(row.key!==change.key||row.sequence<(state.known[row.key]?.sequence??0)||
          result.status==='applied'&&(row.revision!==change.base_revision+1||row.mutation_id!==change.mutation_id||
          !equal(row.payload,change.payload)||!equal(row.field_times,fieldTimes(change.payload,change.field_times))||
          row.deleted_at!==change.deleted_at||(row.last_read_at??0)<(change.last_read_at??0)))throw Error('Invalid library write response');
        if(result.status==='conflict'){
          if(!reconcileLifecycle(row)){
            apply(row,{mergeLocal:change.payload!==null});
            delete state.deletes[row.key];
          }
        }else{
          restoreReadTime(local.get(row.key),row);
          delete state.deletes[row.key];
        }
        state.known[row.key]=row;
        applyMetadata(row);
        if(row.payload?.source==='local_pdf'&&row.payload.url){
          books=books.map(b=>b.cloudLocalId===row.payload.local_id&&b.type==='local'?{...b,cloudSourceUrl:row.payload.url}:b);
        }
        delete state.pending[row.key];
        count++;
      }
      applyRestoredReads();
      // Persist each acknowledged batch, including actual quota rejections,
      // before the next network request. Do not advance the list cursor.
      if(quotaExceeded||Object.hasOwn(state,'quotaRejected'))state.quotaRejected={...rejected};
      if(i<changes.length)await save({books,shelves});
    }
    for(const [key,entry] of Object.entries(rejected)){
      if(state.pending[key]?.mutation_id!==entry.mutationId||local.get(key)?.id!==entry.bookId)delete rejected[key];
    }
    if(quotaExceeded||Object.hasOwn(state,'quotaRejected'))state.quotaRejected=rejected;
    if(quotaExceeded){
      await save({books,shelves});
      throw Object.assign(Error('Cloud library quota reached'),{code:'record_quota_exceeded'});
    }
    // A conflict can preserve a local field that needs a subsequent push.
    // An incomplete round must never authorize skipping that reconciliation.
    let synced=!conflict&&!Object.keys(state.pending).length&&!Object.keys(state.deletes).length;
    if(checkpoint&&synced){
      let mapped=0;
      for(const [key,entry] of local){
        if(entry.payload.kind!=='record')continue;
        const row=state.known[key];
        if(row?.payload){row.bookId=entry.id;mapped++;}
      }
      synced=mapped===books.filter(b=>b.tracked).length;
    }
    state.lastSyncAt=Date.now();await save({books,shelves},synced);
    return {consentRequired:false,batchSize:Math.max(count,1),lastSyncAt:state.lastSyncAt};
  }
  async function status(userId,snapshot){
    const state=(snapshot??await storage.get(LIBRARY_KEY))[LIBRARY_KEY];
    return state?.userId===userId?{consentRequired:!!state.consentRequired,lastSyncAt:state.lastSyncAt||null}:state?{accountChanged:true}:{};
  }
  return {sync,status,deletionPatch};
}
