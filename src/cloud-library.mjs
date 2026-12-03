import {createRecordStore} from './record-store.mjs';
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
    times[key]=now;changed=true;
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

export async function libraryKey(user,p){
  const type=p.kind==='category'?'category':p.source;
  const id=p.kind==='category'?p.id:type==='local_pdf'?p.local_id:p.url;
  const hash=await crypto.subtle.digest('SHA-256',encoder.encode(JSON.stringify(['orna-library-v1',user,type,id])));
  return btoa(String.fromCharCode(...new Uint8Array(hash))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
}
function payload(book){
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
async function validateRow(user,row){
  if(!row||!keyPattern.test(row.key)||!counter(row.revision)||!row.revision||!counter(row.sequence)||!row.sequence||!uuid(row.mutation_id)||!counter(row.updated_at))throw Error('Invalid library response');
  const p=canonical(row.payload);
  const rawTimes=row.field_times;
  if(rawTimes!=null&&(!p||typeof rawTimes!=='object'||Array.isArray(rawTimes)||
    Object.entries(rawTimes).some(([k,v])=>!editableFields(p).includes(k)||!validTime(v))))throw Error('Invalid library field times');
  if(p&&await libraryKey(user,p)!==row.key)throw Error('Invalid library identity');
  const m=row.pdf_metadata;
  if(m!==undefined&&(!p||p.kind!=='record'||p.source==='web'||!m||
    !(m.page_count===null||Number.isSafeInteger(m.page_count)&&m.page_count>0&&m.page_count<=10000000)||
    !(m.cover_id===null||uuid(m.cover_id))))throw Error('Invalid PDF metadata');
  return {...row,payload:p,field_times:fieldTimes(p,rawTimes)};
}
async function entries(user,books,shelves){
  const map=new Map();
  for(const shelf of shelves){
    const p=categoryPayload(shelf);if(p)map.set(await libraryKey(user,p),{payload:p,id:shelf.id,times:fieldTimes(p,shelf.libraryFieldTimes)});
  }
  for(const book of books){
    const p=payload(book);if(p){const key=await libraryKey(user,p);if(!map.has(key))map.set(key,{payload:p,id:book.id,times:fieldTimes(p,book.libraryFieldTimes)});}
  }
  return map;
}
const fresh=userId=>({userId,mode:'orna_cloud',cursor:0,known:{},deletes:{},pending:{},consentRequired:false});
export function createCloudLibrary(storage){
  const records=createRecordStore(storage);
  async function deletionPatch({books=[],shelves=[]}){
    const saved=(await storage.get([LIBRARY_KEY,ACCOUNT_KEY,'ornaCloudProgressV1']));
    const state=saved[LIBRARY_KEY],credential=saved[ACCOUNT_KEY];
    const cfg=saved.ornaCloudProgressV1;
    if(cfg&&(cfg.mode!=='orna_cloud'||cfg.userId!==state?.userId))return {};
    if(!state||state.mode!=='orna_cloud'||state.consentRequired||!storedCredential(credential)||credential.user&&credential.user.id!==state.userId)return {};
    const deletes={...state.deletes};
    for(const [key] of await entries(state.userId,books,shelves)){
      const row=state.known[key];
      const pending=state.pending?.[key];
      if(pending?.payload)deletes[key]={revision:pending.base_revision+1,afterMutation:pending.mutation_id,mutation_id:crypto.randomUUID()};
      else if(row?.payload)deletes[key]={revision:row.revision,mutation_id:crypto.randomUUID()};
    }
    return {[LIBRARY_KEY]:{...state,deletes}};
  }
  async function sync({userId,mode,settingsUpdatedAt,active,request,consent=false,attach=false}){
    let state=(await storage.get(LIBRARY_KEY))[LIBRARY_KEY];
    if(state&&state.userId!==userId&&!attach)return {accountChanged:true};
    if(mode!=='orna_cloud'){
      if(state&&state.userId===userId&&(state.mode!==mode||state.settingsUpdatedAt!==settingsUpdatedAt)&&await active())await storage.set({[LIBRARY_KEY]:{...state,mode,settingsUpdatedAt,deletes:{},pending:{}}});
      return {};
    }
    let {books=[],shelves=[]}=await records.list(['shelves']);
    state=state?.userId===userId?{...state,mode,...(state.mode!==mode||state.settingsUpdatedAt!==settingsUpdatedAt?{deletes:{},pending:{}}:{})}:fresh(userId);
    state.settingsUpdatedAt=settingsUpdatedAt;
    state={...state,known:{...state.known},deletes:{...state.deletes},pending:{...state.pending}};
    const check=async()=>{if(!await active())throw Object.assign(Error('Account changed'),{code:'signed-out'});};
    const call=async(op,body)=>{await check();const result=await request(op,body);await check();if(!result)throw Object.assign(Error('Signed out'),{code:'signed-out'});return result;};
    let persistedBooks=books;
    const save=async({books:next,...patch}={})=>{await check();if(next){await records.replace(next,{...patch,[LIBRARY_KEY]:state},persistedBooks);persistedBooks=next;}else await storage.set({...patch,[LIBRARY_KEY]:state});};
    if(consent){const result=await call('consent',{version:1});if(result.version!==1)throw Error('Invalid consent response');}
    // No metadata leaves the device before an authenticated, consented pull.
    let page;
    try{page=await call('list',{after:state.cursor});}
    catch(error){
      if(error.code!=='invalid_cursor'||state.cursor===0)throw error;
      // The server explicitly rejected this cursor (for example after cloud
      // sync was disabled and re-enabled on another device). The old revisions,
      // tombstones and pending mutations belong to the deleted catalog. Keep
      // device records intact and reconcile against a fresh server baseline.
      state={...fresh(userId),settingsUpdatedAt};
      page=await call('list',{after:0});
    }
    if(page.consentRequired){state.consentRequired=true;await save();return {consentRequired:true};}
    state.consentRequired=false;
    if(page.pdf_metadata_supported===true&&!state.metadataSupported){
      // A legacy client may have consumed metadata-only sequence updates.
      // Replay once on upgrade without losing CAS baselines or pending edits.
      if(state.cursor>0){state.cursor=0;page=await call('list',{after:0});}
      state.metadataSupported=true;
    }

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
    let local=await entries(userId,books,shelves);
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
          const id=old.id;shelves=shelves.filter(s=>s.id!==id);
          books=books.map(b=>b.shelfId===id?withTimes({...b,shelfId:'reading'},Object.fromEntries(Object.entries(b.libraryFieldTimes||{}).filter(([k])=>k!=='category_id'))):b);
        }else if(existing)books=books.filter(b=>b.id!==existing.id);
        local.delete(row.key);
      }else if(p.kind==='category'){
        const old=shelves.find(s=>s.id===p.id);
        shelves=old?shelves.map(s=>s.id===p.id?withTimes({...s,name:p.name},times):s):[...shelves,withTimes({id:p.id,name:p.name},times)];
        local.set(row.key,{id:p.id,payload:p,times});
      }else{
        const old=existing&&books.find(b=>b.id===existing.id);
        const id=old?.id||crypto.randomUUID();
        const next={...(old||{id,tracked:true,firstOpenedAt:p.created_at,lastOpenedAt:p.created_at,readSeconds:0,openCount:0}),
          title:p.title,kind:p.source==='web'?'web':'pdf',type:p.source==='local_pdf'?'local':'online',
          url:p.source==='local_pdf'?(old?.url||p.url||''):p.url,shelfId:p.category_id||'reading',readingStatus:p.reading_status,firstOpenedAt:p.created_at};
        if(p.source==='local_pdf'){next.cloudLocalId=p.local_id;if(p.url)next.cloudSourceUrl=p.url;else delete next.cloudSourceUrl;if(p.content_hash)next.contentHash=p.content_hash;}
        if(p.reading_status!=='finished')delete next.finishedAt;
        const stamped=withTimes(next,times);
        books=old?books.map(b=>b.id===id?stamped:b):[...books,stamped];
        local.set(row.key,{id,payload:p,times});
      }
    };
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
      let cursor=state.cursor;
      for(const raw of page.records){
        const row=await validateRow(userId,raw);
        if(row.sequence<=cursor||row.sequence>page.next_cursor)throw Error('Invalid library cursor');
        cursor=row.sequence;
        const previous=state.known[row.key],pending=state.pending[row.key],intent=state.deletes[row.key];
        if(!previous||row.revision>previous.revision){
          // If the server applied our in-flight write, preserve edits made
          // after the request was sent; otherwise the new remote revision wins.
          const own=pending?.mutation_id===row.mutation_id;
          if(!own||(!intent&&equal(local.get(row.key)?.payload??null,pending.payload)&&equal(local.get(row.key)?.times??{},fieldTimes(pending.payload,pending.field_times))))apply(row,{mergeLocal:!own&&!intent});
          if(intent&&(!own||pending.payload===null))delete state.deletes[row.key];
          delete state.pending[row.key];
          state.known[row.key]=row;
        }else if(row.revision===previous.revision&&row.sequence>previous.sequence){state.known[row.key]=row;}
        if(state.known[row.key]?.revision===row.revision)applyMetadata(row);
        count++;
      }
      if(page.next_cursor!==cursor)throw Error('Invalid library cursor');
      state.cursor=cursor;
      // Persist each page and its cursor together; an interrupted worker can resume.
      await save({books,shelves});
      if(!page.has_more)break;
      local=await entries(userId,books,shelves);
      page=await call('list',{after:state.cursor});
    }

    // Missing local storage is never a delete. Restore from the last observed
    // catalog unless there is an explicit, revision-bound delete intent.
    local=await entries(userId,books,shelves);
    for(const row of Object.values(state.known)){
      if(row.payload&&!local.has(row.key)&&!state.deletes[row.key]){apply(row);applyMetadata(row);}
    }
    // A category may have been deleted remotely while records still reference it.
    const shelfIds=new Set(shelves.map(s=>s.id));
    books=books.map(b=>shelfIds.has(b.shelfId)?b:withTimes({...b,shelfId:'reading'},Object.fromEntries(Object.entries(b.libraryFieldTimes||{}).filter(([k])=>k!=='category_id'))));
    local=await entries(userId,books,shelves);
    const changes=[];
    for(const [key,entry] of local){
      const previous=state.known[key];
      if(state.deletes[key])delete state.deletes[key]; // explicitly re-added
      if(equal(previous?.payload,entry.payload)&&equal(fieldTimes(entry.payload,previous?.field_times),entry.times))continue;
      const pending=state.pending[key];
      changes.push({key,payload:entry.payload,base_revision:previous?.revision||0,
        ...(Object.keys(entry.times).length?{field_times:entry.times}:{}),
        mutation_id:pending&&pending.base_revision===(previous?.revision||0)&&equal(pending.payload,entry.payload)&&equal(fieldTimes(pending.payload,pending.field_times),entry.times)?pending.mutation_id:crypto.randomUUID()});
    }
    for(const [key,intent] of Object.entries(state.deletes)){
      const previous=state.known[key];
      if(!previous?.payload||previous.revision!==intent.revision){
        if(previous?.payload&&intent.afterMutation&&state.pending[key]?.mutation_id===intent.afterMutation){
          // The unacknowledged update was not applied; delete the last known revision.
          changes.push({key,payload:null,base_revision:previous.revision,mutation_id:intent.mutation_id});
        }else{delete state.deletes[key];delete state.pending[key];}
        continue;
      }
      changes.push({key,payload:null,base_revision:intent.revision,mutation_id:intent.mutation_id});
    }
    await save({books,shelves});
    for(let i=0;i<changes.length;i+=20){
      const batch=changes.slice(i,i+20);
      for(const c of batch)state.pending[c.key]=c;
      await save();
      const response=await call('push',{changes:batch});
      if(!Array.isArray(response.results)||response.results.length!==batch.length||new Set(response.results.map(r=>r.key)).size!==batch.length)throw Error('Invalid library write response');
      for(const result of response.results){
        const change=batch.find(c=>c.key===result.key);
        if(!change||!['applied','conflict','quota'].includes(result.status))throw Error('Invalid library write response');
        if(result.status==='quota')throw Error('Cloud library quota reached');
        if(!result.record)throw Error('Missing cloud library record');
        const row=await validateRow(userId,result.record);
        if(row.key!==change.key||(result.status==='applied'&&(row.revision!==change.base_revision+1||row.mutation_id!==change.mutation_id||!equal(row.payload,change.payload)||!equal(row.field_times,fieldTimes(change.payload,change.field_times)))))throw Error('Invalid library write response');
        if(result.status==='conflict')apply(row,{mergeLocal:change.payload!==null});
        state.known[row.key]=row;
        applyMetadata(row);
        if(row.payload?.source==='local_pdf'&&row.payload.url){
          books=books.map(b=>b.cloudLocalId===row.payload.local_id&&b.type==='local'?{...b,cloudSourceUrl:row.payload.url}:b);
        }
        delete state.deletes[row.key];delete state.pending[row.key];
        count++;
      }
      // Do not advance the list cursor from a push result.
      await save({books,shelves});
    }
    state.lastSyncAt=Date.now();await save();
    return {consentRequired:false,batchSize:Math.max(count,1),lastSyncAt:state.lastSyncAt};
  }
  async function status(userId){
    const state=(await storage.get(LIBRARY_KEY))[LIBRARY_KEY];
    return state?.userId===userId?{consentRequired:!!state.consentRequired,lastSyncAt:state.lastSyncAt||null}:state?{accountChanged:true}:{};
  }
  return {sync,status,deletionPatch};
}
