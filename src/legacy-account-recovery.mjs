// Recover only authenticated account-owned, acknowledged cloud snapshots.
// The legacy shared book values, local edits, pending mutations and cache
// blobs have no trustworthy ownership. Keep them locked and unchanged.
import {ACCOUNT_KEY,storedCredential} from './account-client.mjs';
import {LIBRARY_LAYOUT_KEY,libraryStorageKey,openAccountLibrary} from './account-library-storage.mjs';
import {BOOK_INDEX,bookKey,identity} from './record-store.mjs';
import {LIBRARY_KEY,validateRow} from './cloud-library.mjs';
import {CLOUD_KEY,recordKey} from './cloud-progress.mjs';
import {validPage} from './pdf-progress.mjs';

const quarantine=key=>libraryStorageKey('quarantine',key);
const nonempty=value=>Boolean(value&&typeof value==='object'&&Object.keys(value).length);
const counter=value=>Number.isSafeInteger(value)&&value>=0;
export async function legacyRecoveryStatus(raw){
  const keys=[LIBRARY_LAYOUT_KEY,...[BOOK_INDEX,'shelves',LIBRARY_KEY,CLOUD_KEY,'ornaPdfStorageV1','coverStatuses'].map(quarantine)];
  const data=await raw.get(keys);
  if(data[LIBRARY_LAYOUT_KEY]?.legacyOwner!=='quarantine')return {legacyLocked:false};
  const catalog=data[quarantine(LIBRARY_KEY)],progress=data[quarantine(CLOUD_KEY)],pdf=data[quarantine('ornaPdfStorageV1')];
  return {legacyLocked:Boolean(data[quarantine(BOOK_INDEX)]?.length||data[quarantine('shelves')]?.some(s=>s.id!=='reading')||
    nonempty(catalog?.known)||nonempty(catalog?.pending)||nonempty(catalog?.deletes)||nonempty(progress?.known)||nonempty(pdf?.records)||nonempty(data[quarantine('coverStatuses')]))};
}

const queues=new WeakMap();
export function recoverLegacyAccount(raw,lease){
  const previous=queues.get(raw)||Promise.resolve();
  const current=previous.catch(()=>{}).then(()=>recover(raw,lease));
  queues.set(raw,current);
  return current.finally(()=>{if(queues.get(raw)===current)queues.delete(raw);});
}
async function recover(raw,boundLease){
  const lease=boundLease||await openAccountLibrary(raw);
  await lease.assertActive();
  if(lease.owner==='guest')return {restored:0};
  const {[ACCOUNT_KEY]:credential}=await raw.get(ACCOUNT_KEY);
  const user=storedCredential(credential)?.user?.id;
  if(!user||lease.owner!=='account:'+user)throw Error('Account library scope changed');
  const target=key=>libraryStorageKey(lease.owner,key);
  const marker=target('legacyRecoveryV1');
  const state=await raw.get([marker,target(BOOK_INDEX),target('shelves'),target(LIBRARY_KEY),target(CLOUD_KEY),LIBRARY_LAYOUT_KEY,quarantine(LIBRARY_KEY),quarantine(CLOUD_KEY)]);
  await lease.assertActive();
  if(state[marker]||state[LIBRARY_LAYOUT_KEY]?.legacyOwner!=='quarantine')return {restored:0};
  // Once a new library has activity, never resurrect or overwrite it.
  if(Object.hasOwn(state,target(BOOK_INDEX))||Object.hasOwn(state,target(LIBRARY_KEY))||Object.hasOwn(state,target(CLOUD_KEY))||
     state[target('shelves')]?.some(s=>s.id!=='reading')){
    await lease.assertActive();
    await raw.set({[marker]:{version:1,restored:0}});
    await lease.assertActive();
    return {restored:0};
  }
  const catalog=state[quarantine(LIBRARY_KEY)];
  const progress=state[quarantine(CLOUD_KEY)];
  const rows=[];
  if(catalog?.userId===user){
    for(const [key,row] of Object.entries(catalog.known||{})){
      if(key!==row?.key||!row.payload||catalog.deletes?.[key]||catalog.pending?.[key]?.payload===null)continue;
      try{rows.push(await validateRow(user,row));}catch{/* Invalid or foreign row remains quarantined. */}
    }
  }
  const shelves=[{id:'reading',name:'未分类'},...rows.filter(r=>r.payload.kind==='category').map(r=>({id:r.payload.id,name:r.payload.name}))];
  const shelfIds=new Set(shelves.map(s=>s.id)),books=[];
  for(const {payload:p,pdf_metadata:m} of rows){
    if(p.kind!=='record')continue;
    const book={id:crypto.randomUUID(),tracked:true,kind:p.source==='web'?'web':'pdf',type:p.source==='local_pdf'?'local':'online',url:p.url||'',title:p.title,
      shelfId:shelfIds.has(p.category_id)?p.category_id:'reading',readingStatus:p.reading_status,firstOpenedAt:p.created_at,lastOpenedAt:p.created_at,readSeconds:0,openCount:0};
    if(p.source==='local_pdf'){
      book.cloudLocalId=p.local_id;
      if(p.url)book.cloudSourceUrl=p.url;
      if(p.content_hash)book.contentHash=p.content_hash;
    }
    if(m&&book.kind==='pdf'){
      book.cloudPdfMetadata={userId:user,pageCount:m.page_count,coverId:m.cover_id};
      if(m.page_count)book.pdfMetadata={url:book.url,pageCount:m.page_count};
    }
    if(progress?.userId===user&&book.kind==='pdf'){
      const key=await recordKey(user,book),known=key&&progress.known?.[key];
      if(known&&validPage(known.page)&&counter(known.revision)&&known.revision>0){
        // This is a confirmed server baseline, not a new reading action.
        book.progress={version:2,page:known.page,updatedAt:0};
        book.nativeProgressRestore='pending';
        book.nativeProgressRestoreSource='cloud';
      }
    }
    books.push(book);
  }
  const patch={[marker]:{version:1,restored:books.length}};
  if(books.length||shelves.length>1){
    patch[target(BOOK_INDEX)]=books.map(identity);
    patch[target('shelves')]=shelves;
    for(const book of books)patch[target(bookKey(book.id))]=book;
  }
  await lease.assertActive();
  // Marker and restored records commit together, before any domain controller
  // or cloud request is allowed to access this library. No root data deleted.
  await raw.set(patch);
  await lease.assertActive();
  return {restored:books.length};
}
