import test from 'node:test';
import assert from 'node:assert/strict';
import {ACCOUNT_KEY,ACCOUNT_EPOCH_KEY} from '../src/account-client.mjs';
import {initializeAccountLibraries,openAccountLibrary,libraryStorageKey,LIBRARY_LAYOUT_KEY} from '../src/account-library-storage.mjs';
import {recoverLegacyAccount,legacyRecoveryStatus} from '../src/legacy-account-recovery.mjs';
import {libraryKey,LIBRARY_KEY} from '../src/cloud-library.mjs';
import {CLOUD_KEY,recordKey} from '../src/cloud-progress.mjs';
import {BOOK_INDEX,bookKey,identity,createRecordStore} from '../src/record-store.mjs';
const category='11111111-1111-4111-8111-111111111111';
const mutation='22222222-2222-4222-8222-222222222222';
const localId='33333333-3333-4333-8333-333333333333';
const account=id=>({user:{id,name:id,email:id+'@example.test'},token:'a'.repeat(43),refreshToken:'r'.repeat(43),scope:'device:'+id,expiresAt:Date.now()+3600000});
function fixture(data={}){
 const raw={
  get:async keys=>structuredClone(keys===null?data:Object.fromEntries((Array.isArray(keys)?keys:[keys]).filter(k=>Object.hasOwn(data,k)).map(k=>[k,data[k]]))),
  set:async patch=>Object.assign(data,structuredClone(patch)),
  remove:async keys=>{for(const k of Array.isArray(keys)?keys:[keys])delete data[k];}
 };
 const login=id=>{data[ACCOUNT_KEY]=account(id);data[ACCOUNT_EPOCH_KEY]=crypto.randomUUID();};
 return {raw,data,login};
}
const record=(url,title,source='online_pdf')=>({kind:'record',source,url,local_id:source==='local_pdf'?localId:null,content_hash:null,title,category_id:category,reading_status:'reading',created_at:100});
async function row(user,payload,sequence){
 return {key:await libraryKey(user,payload),payload,sequence,revision:1,mutation_id:mutation,updated_at:200};
}
async function seed(){
 const acknowledged=await row('A',record('https://example.test/book.pdf','A cloud title'),1);
 const cat=await row('A',{kind:'category',id:category,name:'A category'},2);
 const deleted=await row('A',record('https://example.test/deleted.pdf','Deleted'),3);
 const wrong=await row('B',record('https://example.test/b.pdf','B private'),4);
 const local=await row('A',record('file:///private/A.pdf','A local PDF','local_pdf'),5);
 const books=[
  {id:'same',kind:'pdf',type:'online',url:acknowledged.payload.url,tracked:true,title:'B private renamed title',shelfId:category,progress:{version:2,page:99,updatedAt:900}},
  {id:'ambiguous',kind:'pdf',type:'online',url:'https://example.test/unsynced.pdf',tracked:true,title:'Unowned',shelfId:category},
  {id:localId,kind:'pdf',type:'local',cloudLocalId:localId,url:'file:///private/B.pdf',tracked:true,title:'B private path',shelfId:category}
 ];
 const key=await recordKey('A',books[0]);
 return {
  [BOOK_INDEX]:books.map(identity),...Object.fromEntries(books.map(b=>[bookKey(b.id),b])),
  shelves:[{id:'reading',name:'未分类'},{id:category,name:'B renamed category'}],
  [LIBRARY_KEY]:{userId:'A',mode:'orna_cloud',cursor:5,known:Object.fromEntries([acknowledged,cat,deleted,wrong,local].map(r=>[r.key,r])),deletes:{[deleted.key]:{revision:1,mutation_id:mutation}},pending:{[wrong.key]:{payload:wrong.payload}}},
  [CLOUD_KEY]:{userId:'A',mode:'orna_cloud',known:{[key]:{bookId:'same',page:12,revision:3,checkedAt:400}},cursor:10},
  coverStatuses:{same:{state:'ready'}},[ACCOUNT_KEY]:account('B')
 };
}
test('only acknowledged metadata owned by the active account is restored; mixed raw data and pending writes remain quarantined',async()=>{
 const f=fixture(await seed());await initializeAccountLibraries(f.raw);
 const guest=await recoverLegacyAccount(f.raw);assert.equal(guest.restored,0);
 assert.deepEqual((await createRecordStore(await openAccountLibrary(f.raw)).list()).books,[]); // B cannot claim A's data
 f.login('A');
 const result=await recoverLegacyAccount(f.raw);assert.equal(result.restored,2);
 const lease=await openAccountLibrary(f.raw),data=await createRecordStore(lease).list(['shelves',LIBRARY_KEY,CLOUD_KEY,'coverStatuses']);
 assert.deepEqual(data.books.map(b=>b.title).sort(),['A cloud title','A local PDF']);
 assert.equal(data.books.find(b=>b.type==='local').url,'file:///private/A.pdf');
 assert.equal(data.books.find(b=>b.type==='online').progress.page,12);
 assert.equal(data.shelves.find(s=>s.id===category).name,'A category');
 assert.equal(data[LIBRARY_KEY],undefined,'do not replay legacy pending mutations or cursors');
 assert.equal(data[CLOUD_KEY],undefined);
 assert.equal(data.coverStatuses,undefined);
 assert.equal(f.data[libraryStorageKey('quarantine',bookKey('same'))].title,'B private renamed title');
 assert.ok(f.data[libraryStorageKey('quarantine',LIBRARY_KEY)].pending);
 assert.equal((await legacyRecoveryStatus(f.raw)).legacyLocked,true);
 // Repeat after deletion, logout/re-login or worker restart never resurrects.
 await createRecordStore(lease).replace([]);
 f.login('A');await recoverLegacyAccount(f.raw);
 assert.deepEqual((await createRecordStore(await openAccountLibrary(f.raw)).list()).books,[]);
 delete f.data[ACCOUNT_KEY];f.data[ACCOUNT_EPOCH_KEY]='guest';
 assert.deepEqual((await createRecordStore(await openAccountLibrary(f.raw)).list()).books,[]);
});
test('recovery is atomic, restart-safe, and never overwrites a new account library',async()=>{
 const f=fixture(await seed());await initializeAccountLibraries(f.raw);f.login('A');
 const set=f.raw.set;let fail=true;
 f.raw.set=async patch=>{if(fail){fail=false;throw Error('interrupted commit');}return set(patch);};
 await assert.rejects(recoverLegacyAccount(f.raw),/interrupted/);
 assert.deepEqual((await createRecordStore(await openAccountLibrary(f.raw)).list()).books,[]);
 assert.equal((await recoverLegacyAccount(f.raw)).restored,2);
 const saved=await createRecordStore(await openAccountLibrary(f.raw)).list();
 assert.equal(saved.books.length,2);
 assert.equal((await recoverLegacyAccount(f.raw)).restored,0);
 const other=fixture(await seed());await initializeAccountLibraries(other.raw);other.login('A');
 const lease=await openAccountLibrary(other.raw);await createRecordStore(lease).replace([{id:'existing',url:'https://example.test/current',title:'Existing',kind:'web',tracked:true}]);
 assert.equal((await recoverLegacyAccount(other.raw)).restored,0);
 assert.deepEqual((await createRecordStore(lease).list()).books.map(b=>b.title),['Existing']);
});
test('empty/default-only legacy storage does not show a recovery warning',async()=>{
 const f=fixture({[BOOK_INDEX]:[],shelves:[{id:'reading',name:'未分类'}]});await initializeAccountLibraries(f.raw);
 assert.equal((await legacyRecoveryStatus(f.raw)).legacyLocked,false);
});

test('account transition while reading the legacy cache aborts the recovery without writing into the next account',async()=>{
 const f=fixture(await seed());await initializeAccountLibraries(f.raw);f.login('A');
 const lease=await openAccountLibrary(f.raw),get=f.raw.get;
 let enter,release;
 const entered=new Promise(r=>enter=r),gate=new Promise(r=>release=r);
 f.raw.get=async keys=>{
   const result=await get(keys);
   if(Array.isArray(keys)&&keys.includes(libraryStorageKey('quarantine',LIBRARY_KEY))){enter();await gate;}
   return result;
 };
 const pending=recoverLegacyAccount(f.raw,lease),rejected=assert.rejects(pending,/scope/i);
 await entered;f.login('B');release();await rejected;
 assert.deepEqual((await createRecordStore(await openAccountLibrary(f.raw)).list()).books,[]);
 f.login('A');assert.equal((await recoverLegacyAccount(f.raw)).restored,2);
});
