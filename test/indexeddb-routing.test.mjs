import test from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory,IDBKeyRange} from 'fake-indexeddb';
import {createIndexedLibrary,openLibraryDatabase} from '../src/indexeddb-library.mjs';
import {openRoutedAccountLibrary} from '../src/indexeddb-routing.mjs';
import {libraryStorageKey,LIBRARY_LAYOUT_KEY} from '../src/account-library-storage.mjs';
import {ACCOUNT_KEY,ACCOUNT_EPOCH_KEY} from '../src/account-client.mjs';
import {createRecordStore,BOOK_INDEX,bookKey,identity} from '../src/record-store.mjs';
import {createAccountLibraryServices} from '../src/account-library-services.mjs';
import {LIBRARY_KEY,libraryKey,payload} from '../src/cloud-library.mjs';

const book=(id,extra={})=>({id,title:id,url:'https://example.invalid/'+id+'.pdf',tracked:true,shelfId:'reading',...extra});
function lockManager(){
  const tails=new Map();
  return {request(name,options,fn){
    const work=(tails.get(name)||Promise.resolve()).then(()=>fn({name,mode:options.mode}));
    tails.set(name,work.catch(()=>{}));return work;
  }};
}
async function fixture(){
  const data={[LIBRARY_LAYOUT_KEY]:{version:1},[ACCOUNT_EPOCH_KEY]:'guest-1',uiTheme:'dark'};
  const writes=[];
  const raw={
    getKeys:async()=>Object.keys(data),
    get:async keys=>Object.fromEntries((keys===null?Object.keys(data):Array.isArray(keys)?keys:[keys]).filter(k=>Object.hasOwn(data,k)).map(k=>[k,structuredClone(data[k])])),
    set:async patch=>{writes.push(Object.keys(patch));Object.assign(data,structuredClone(patch));},
    remove:async keys=>{for(const key of keys)delete data[key];}
  };
  const factory=new IDBFactory(),db=await openLibraryDatabase({factory}),locks=lockManager();
  const open=()=>openRoutedAccountLibrary(raw,{db,locks,keyRange:IDBKeyRange});
  return {data,raw,writes,db,open,locks};
}
test('existing record-store operations survive cutover with one authority and exact membership order',async()=>{
  const f=await fixture();try{
    const lease=await f.open(),store=createRecordStore(lease);
    const a=book('a'),b=book('b'),c=book('c');
    await store.replace([a,b],{shelves:[{id:'reading',name:'Reading'}]});
    assert.equal((await lease.migrate()).phase,'complete');
    assert.deepEqual(await store.list(['shelves']),{books:[a,b],shelves:[{id:'reading',name:'Reading'}]});
    f.writes.length=0;
    await store.update({...a,progress:{page:8}},a,{ornaCloudProgressV1:{cursor:1}});
    await store.replace([b,c],{ornaCloudLibraryV1:{cursor:2}});
    await store.replace([c,b]);
    assert.deepEqual((await store.list()).books,[c,b]);
    assert.deepEqual(await store.identities(),[identity(c),identity(b)]);
    assert.deepEqual(await lease.get(['ornaCloudProgressV1','ornaCloudLibraryV1']),{ornaCloudProgressV1:{cursor:1},ornaCloudLibraryV1:{cursor:2}});
    assert.equal(await store.get('a'),undefined);assert.deepEqual(f.writes,[]);
    assert.equal(Object.keys(f.data).filter(k=>k.startsWith('ornaLibrary:guest:')).length,0);
    // Direct cloud progress patch must preserve index and metadata atomicity.
    await lease.set({[bookKey('b')]:{...b,progress:{page:9}},ornaCloudProgressV1:{cursor:3}});
    assert.equal((await store.get('b')).progress.page,9);
    assert.equal((await lease.get('ornaCloudProgressV1')).ornaCloudProgressV1.cursor,3);
    await assert.rejects(lease.set({[bookKey('unindexed')]:book('unindexed')}),/membership/i);
    await assert.rejects(lease.set({[BOOK_INDEX]:[identity(c)]}),/membership/i);
    await assert.rejects(lease.set({[bookKey('b')]:{...b,url:'https://other.invalid'}}),/identity/i);
    assert.deepEqual(await store.identities(),[identity(c),identity(b)]);
  }finally{f.db.close();}
});
test('exclusive migration waits for in-flight legacy writes and queued writes follow cutover',async()=>{
  const f=await fixture();try{
    const one=await f.open(),two=await f.open(),store=createRecordStore(one);
    const a=book('a');await store.replace([a]);
    let entered,release;
    const waiting=new Promise(r=>entered=r),gate=new Promise(r=>release=r);
    const original=f.raw.set;
    f.raw.set=async patch=>{entered();await gate;await original(patch);};
    const pending=one.set({[bookKey('a')]:{...a,title:'before cutover'}});
    await waiting;
    let migrated=false;
    const migration=two.migrate().then(v=>{migrated=true;return v;});
    const after=one.set({[bookKey('a')]:{...a,title:'after cutover'}});
    await new Promise(r=>setImmediate(r));assert.equal(migrated,false);
    release();await Promise.all([pending,migration,after]);
    assert.equal((await store.get('a')).title,'after cutover');
    assert.equal(Object.keys(f.data).filter(k=>k.startsWith('ornaLibrary:guest:')).length,0);
  }finally{f.db.close();}
});
test('committed cleanup failure routes to IndexedDB and stale account lease cannot write',async()=>{
  const f=await fixture();try{
    const lease=await f.open(),store=createRecordStore(lease),a=book('a');
    await store.replace([a]);
    const remove=f.raw.remove;f.raw.remove=async()=>{throw Error('interrupted');};
    await assert.rejects(lease.migrate(),/interrupted/);
    assert.ok(await lease.revision()>0,'the committed library is visible before cleanup');
    await store.update({...a,title:'new authority'},a);
    f.raw.remove=remove;
    await lease.migrate();assert.equal((await store.get('a')).title,'new authority');
    f.data[ACCOUNT_KEY]={token:'a'.repeat(43),expiresAt:Date.now()+3600000,user:{id:'A'}};
    f.data[ACCOUNT_EPOCH_KEY]='A';
    await assert.rejects(lease.set({shelves:[]}),/scope/i);
    const other=await f.open();await other.migrate();
    assert.deepEqual((await createRecordStore(other).list()).books,[]);
  }finally{f.db.close();}
});

test('reading activity persists across IndexedDB cutover and stays account-isolated',async()=>{
  const {prepareReadingIncrement,readReadingActivity}=await import('../src/reading-activity.mjs');
  const f=await fixture();try{
    const lease=await f.open(),store=createRecordStore(lease),a=book('a');
    await store.replace([a]);
    const now=new Date(2026,11,19,12).getTime();
    let patch=await prepareReadingIncrement(lease,now,30);
    await store.update({...a,readSeconds:30},a,patch);
    assert.deepEqual(await lease.activityDays(),{'2026-12-19':30});
    await lease.migrate();
    assert.deepEqual(await lease.activityDays(),{'2026-12-19':30});
    assert.equal((await readReadingActivity(lease,'year',now)).seconds,30);
    const previous=await store.get('a');
    patch=await prepareReadingIncrement(lease,now+30000,30);
    await store.update({...previous,readSeconds:60},previous,patch);
    assert.equal((await readReadingActivity(lease,'year',now+30000)).seconds,60);
    f.data[ACCOUNT_KEY]={token:'a'.repeat(43),expiresAt:Date.now()+3600000,user:{id:'A'}};
    f.data[ACCOUNT_EPOCH_KEY]='A';
    await assert.rejects(readReadingActivity(lease,'year',now),/scope/i);
    const other=await f.open();await other.migrate();
    assert.equal((await readReadingActivity(other,'year',now)).seconds,0);
    assert.deepEqual(await other.activityDays(),{});
  }finally{f.db.close();}
});

test('routed Add commits one book and category without reading, writing or broadcasting the membership list',async t=>{
  const f=await fixture();
  t.after(()=>f.db.close());
  const events=[];
  const lease=await openRoutedAccountLibrary(f.raw,{db:f.db,locks:f.locks,keyRange:IDBKeyRange,onCommitted:e=>events.push(e)});
  const store=createRecordStore(lease);
  const original=book('a',{progress:{page:73}});
  await store.replace([original],{shelves:[{id:'reading',name:'Reading'}]});
  await assert.rejects(lease.enroll(original.url,()=>assert.fail('no legacy write')),/migration/i);
  await lease.migrate();
  const revision=await lease.revision();
  events.length=0;
  const {IDBIndex,IDBObjectStore}=await import('fake-indexeddb');
  for(const type of [IDBIndex,IDBObjectStore])for(const name of ['getAll','getAllKeys']){
    t.mock.method(type.prototype,name,()=>assert.fail('full-library scan during Add'));
  }
  const writes=[];
  for(const method of ['add','put']){
    const write=IDBObjectStore.prototype[method];
    t.mock.method(IDBObjectStore.prototype,method,function(row,...rest){
      if(this.name==='records')writes.push(row.id);
      return write.call(this,row,...rest);
    });
  }
  const existing=await store.findTracked(original.url+'#page=3');
  assert.deepEqual(existing,original);
  const newBook=book('b',{shelfId:'new'});
  assert.equal(await store.findTracked(newBook.url),undefined);
  const create=()=>lease.enroll(newBook.url,(previous,shelves)=>previous?{book:previous}:
    {book:newBook,shelves:[...shelves,{id:'new',name:'New'}]});
  const [one,two]=await Promise.all([create(),create()]);
  assert.deepEqual(one,{book:newBook,added:true});
  assert.deepEqual(two,{book:newBook,added:false});
  assert.deepEqual(writes,['b']);
  assert.equal(events.length,1);
  assert.deepEqual(Object.keys(events[0].changes).sort(),['book:b','shelves']);
  assert.equal(events[0].revision,revision+1);
  assert.deepEqual(await store.get('a'),original);
  assert.equal((await lease.get('shelves')).shelves.length,2);
  await assert.rejects(lease.enroll(original.url,()=>{throw Error('duplicate category');}),/duplicate category/);
  assert.equal(await lease.revision(),revision+1);
  f.data[ACCOUNT_EPOCH_KEY]='next';
  await assert.rejects(lease.findTracked(newBook.url),/scope/i);
  await assert.rejects(create(),/scope/i);
});

test('background recovery and the Records view reuse full rows from a single IDB snapshot',async t=>{
  const f=await fixture();
  t.after(()=>f.db.close());
  const lease=await f.open(),store=createRecordStore(lease);
  const books=[book('saved'),book('hidden',{tracked:false})],shelves=[{id:'s',name:'Shelf'}];
  await store.replace(books,{shelves});
  await lease.migrate();
  const {IDBObjectStore}=await import('fake-indexeddb');
  const get=IDBObjectStore.prototype.get;
  let individual=0;
  t.mock.method(IDBObjectStore.prototype,'get',function(...args){
    if(this.name==='records')individual++;
    return get.apply(this,args);
  });
  assert.deepEqual(await store.list(['shelves']),{books,shelves});
  const {createLibrarySnapshotReader}=await import('../src/record-store.mjs');
  const reader=createLibrarySnapshotReader(store);
  const first=await reader.read(['shelves']);
  assert.deepEqual(first,{books:books.slice(0,1),shelves});
  assert.equal(individual,0);
  const second=await reader.read([],{full:false});
  assert.equal(second.books[0],first.books[0]);
});

const catalog={userId:'A',cursor:20,settingsUpdatedAt:5,metadataSupported:true};
const synced=expectedLibraryRevision=>({expectedLibraryRevision,synced:true});
const clean=libraryRevision=>({...catalog,libraryRevision,syncedRevision:libraryRevision,dirtyIds:[]});
test('catalog checkpoint is lightweight, scoped and revision-guarded through the account service',async t=>{
  const f=await fixture();
  t.after(()=>f.db.close());
  function select(id){
    f.data[ACCOUNT_KEY]={token:'a'.repeat(43),expiresAt:Date.now()+3600000,user:{id}};
    f.data[ACCOUNT_EPOCH_KEY]=crypto.randomUUID();
  }
  select('A');
  const services=await createAccountLibraryServices({storage:{local:f.raw}},{},{openLibrary:f.open});
  t.after(services.dispose);
  const {lease,storage}=services;
  assert.equal(await storage.catalogCheckpoint(),null);
  await lease.migrate();
  assert.deepEqual(await storage.catalogCheckpoint(),{libraryRevision:0});
  const patch={[LIBRARY_KEY]:{...catalog,known:{a:{title:'A private'}}}};
  assert.equal(await storage.set(patch,synced(0)),0);
  assert.deepEqual(await storage.catalogCheckpoint(),clean(0));
  await assert.rejects(storage.set({shelves:[]},synced(0)),/catalog/i);
  await assert.rejects(storage.set({[LIBRARY_KEY]:{...catalog,cursor:40}},synced(1)),/Library revision changed/);
  assert.deepEqual(await storage.get(LIBRARY_KEY),patch);
  select('B');
  await assert.rejects(storage.catalogCheckpoint(),/scope/i);
  const other=await f.open();await other.migrate();
  assert.deepEqual(await other.catalogCheckpoint(),{libraryRevision:0});
  select('A');
  assert.deepEqual(await (await f.open()).catalogCheckpoint(),clean(0));
});

test('catalog tracks changed payloads once per commit, including derived reading status and field timestamps',async t=>{
  const f=await fixture();t.after(()=>f.db.close());
  const lease=await f.open(),store=createRecordStore(lease);
  const a=book('a'),b=book('b');
  await store.replace([a]);await lease.migrate();
  await lease.set({[LIBRARY_KEY]:catalog},synced(0));
  await lease.set({[bookKey('a')]:{...a,readSeconds:5,progress:{page:1},lastOpenedAt:300},
    coverStatuses:{a:{state:'ready'}},ornaCloudProgressV1:{cursor:22}});
  assert.deepEqual(await lease.catalogCheckpoint(),clean(0));
  await lease.enroll(b.url,()=>({book:b}));
  assert.deepEqual(await lease.catalogCheckpoint(),{...clean(0),libraryRevision:1,dirtyIds:['b']});
  // A stale sync snapshot omits the enrollment. A revision conflict must be
  // reported before treating that snapshot as a corrupt membership list.
  await assert.rejects(lease.set({[BOOK_INDEX]:[identity(a)],[LIBRARY_KEY]:catalog},synced(0)),/Library revision changed/);
  const reading={...a,progress:{page:2}};
  await lease.set({[bookKey('a')]:reading,[bookKey('b')]:{...b,title:'renamed'}});
  const checkpoint={...clean(0),libraryRevision:2,dirtyIds:['b','a']};
  assert.deepEqual(await lease.catalogCheckpoint(),checkpoint);
  await lease.set({[bookKey('a')]:{...reading,progress:{page:12},readSeconds:90}});
  assert.deepEqual(await lease.catalogCheckpoint(),checkpoint);
  await lease.set({[bookKey('a')]:{...reading,libraryFieldTimes:{title:32}}});
  assert.deepEqual(await lease.catalogCheckpoint(),{...checkpoint,libraryRevision:3});
  await assert.rejects(lease.set({[bookKey('a')]:a,[LIBRARY_KEY]:catalog},synced(2)),/Library revision changed/);
  assert.equal((await store.get('a')).libraryFieldTimes.title,32);
  const next=await lease.set({[LIBRARY_KEY]:{...catalog,lastSyncAt:50}},synced(3));
  assert.equal(next,3);
  assert.deepEqual(await lease.catalogCheckpoint(),clean(next));
});

test('partial sync, resets, membership and category changes require full reconciliation',async t=>{
  const f=await fixture();t.after(()=>f.db.close());
  const lease=await f.open(),store=createRecordStore(lease);
  const a=book('a'),b=book('b'),c=book('a',{url:'https://other.invalid/new.pdf'});
  await store.replace([a,b]);await lease.migrate();
  let revision=0;
  await lease.set({[LIBRARY_KEY]:catalog},synced(0));
  assert.equal(await lease.set({[LIBRARY_KEY]:{...catalog,cursor:21}},{expectedLibraryRevision:0,synced:false}),0);
  assert.deepEqual(await lease.catalogCheckpoint(),{libraryRevision:0});
  for(const change of [
    ()=>lease.set({[LIBRARY_KEY]:{...catalog,consentRequired:true}}),
    ()=>lease.remove(LIBRARY_KEY),
    ()=>lease.set({shelves:[{id:'reading',name:'Reading'}]}),
    ()=>store.replace([b,a]),
    ()=>store.replace([b,c]),
    ()=>store.replace([c])
  ]){
    revision=await lease.set({[LIBRARY_KEY]:catalog},synced(revision));
    assert.deepEqual(await lease.catalogCheckpoint(),clean(revision));
    await change();
    assert.deepEqual(await lease.catalogCheckpoint(),{libraryRevision:++revision});
  }
  revision=await lease.set({[LIBRARY_KEY]:catalog},synced(revision));
  await lease.set({[LIBRARY_KEY]:catalog});
  assert.equal((await lease.catalogCheckpoint()).syncedRevision,undefined);
});

test('the catalog dirty list is bounded and never keeps a partial set of changes',async t=>{
  const f=await fixture();t.after(()=>f.db.close());
  const lease=await f.open(),store=createRecordStore(lease);
  await lease.migrate();await lease.set({[LIBRARY_KEY]:catalog},synced(0));
  const books=Array.from({length:128},(_,i)=>book('item-'+i));
  await store.replace(books);
  assert.deepEqual(await lease.catalogCheckpoint(),{...clean(0),libraryRevision:1,dirtyIds:books.map(b=>b.id)});
  const extra=book('extra');await lease.enroll(extra.url,()=>({book:extra}));
  assert.deepEqual(await lease.catalogCheckpoint(),{libraryRevision:2});
});

test('aborted catalog checkpoint leaves the previous cursor, record and revisions intact',async t=>{
  const f=await fixture();t.after(()=>f.db.close());
  const lease=await f.open(),store=createRecordStore(lease),a=book('a');
  await store.replace([a]);await lease.migrate();
  await lease.set({[LIBRARY_KEY]:catalog},synced(0));
  const baseline=await lease.revision();
  const {IDBObjectStore}=await import('fake-indexeddb');
  const put=IDBObjectStore.prototype.put;
  t.mock.method(IDBObjectStore.prototype,'put',function(value,...args){
    if(this.name==='state'&&value?.syncedRevision!==undefined)throw new DOMException('Quota','QuotaExceededError');
    return put.call(this,value,...args);
  });
  await assert.rejects(lease.set({[bookKey('a')]:{...a,title:'new'},[LIBRARY_KEY]:{...catalog,cursor:30}},synced(0)),{name:'QuotaExceededError'});
  assert.deepEqual(await lease.catalogCheckpoint(),clean(0));
  assert.deepEqual(await lease.get(LIBRARY_KEY),{[LIBRARY_KEY]:catalog});
  assert.deepEqual(await store.get('a'),a);
  assert.equal(await lease.revision(),baseline);
});

test('checkpoint writes alone do not advance the UI revision or produce library events',async t=>{
  const f=await fixture();t.after(()=>f.db.close());
  const events=[];
  const lease=await openRoutedAccountLibrary(f.raw,{db:f.db,locks:f.locks,keyRange:IDBKeyRange,onCommitted:e=>events.push(e)});
  await lease.migrate();
  await lease.set({[LIBRARY_KEY]:catalog},synced(0));
  const revision=await lease.revision();
  events.length=0;
  await lease.set({[LIBRARY_KEY]:catalog},{expectedLibraryRevision:0,synced:false});
  assert.deepEqual(await lease.catalogCheckpoint(),{libraryRevision:0});
  await lease.set({[LIBRARY_KEY]:catalog},synced(0));
  assert.deepEqual(await lease.catalogCheckpoint(),clean(0));
  assert.equal(await lease.revision(),revision);
  assert.deepEqual(events,[]);
});

async function restoreFixture(t){
  const f=await fixture(),events=[];
  t.after(()=>f.db.close());
  async function login(id){
    f.data[ACCOUNT_KEY]={token:'a'.repeat(43),expiresAt:Date.now()+3600000,user:{id}};
    f.data[ACCOUNT_EPOCH_KEY]=crypto.randomUUID();
    const lease=await openRoutedAccountLibrary(f.raw,{db:f.db,locks:f.locks,keyRange:IDBKeyRange,onCommitted:e=>events.push(e)});
    await lease.migrate();
    return lease;
  }
  const pages=owner=>new Promise((resolve,reject)=>{
    const req=f.db.transaction('state').objectStore('state').count(IDBKeyRange.bound([owner,'catalogPage'],[owner,'catalogPage',[]]));
    req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
  });
  return {...f,login,pages,events};
}
async function restorePage(id,expectedLibraryRevision=0,userId='A'){
  const after=expectedLibraryRevision*10,cursor=after+10;
  const item=book(id),p=payload(item),key=await libraryKey(userId,p);
  const known={[key]:{key,payload:p,sequence:cursor,revision:1,mutation_id:crypto.randomUUID(),updated_at:1}};
  return {expectedLibraryRevision,books:[item],shelves:[{id:'reading',name:'Reading'}],after,
    catalog:{userId,mode:'orna_cloud',consentRequired:false,metadataSupported:true,settingsUpdatedAt:1,cursor,known,deletes:{},pending:{}}};
}

test('restore pages reopen as one catalog and notify only the new records until a normal write compacts them',async t=>{
  const f=await restoreFixture(t),lease=await f.login('A');
  const one=await restorePage('a'),two=await restorePage('b',1);
  assert.equal(await lease.commitCatalogPage({...one,morePages:true}),1);
  assert.deepEqual(f.events.at(-1).changes[LIBRARY_KEY],{morePages:true});
  f.events.length=0;
  assert.equal(await lease.commitCatalogPage(two),2);
  assert.equal(f.events.length,1);
  const {changes}=f.events[0];
  assert.deepEqual(changes[bookKey('b')].newValue,two.books[0]);
  assert.equal(changes[bookKey('a')],undefined);
  assert.equal(changes[BOOK_INDEX],undefined);
  assert.deepEqual(changes[LIBRARY_KEY],{});
  const resumed=await f.open(),library=createIndexedLibrary(f.db,resumed,{keyRange:IDBKeyRange});
  const full={...two.catalog,known:{...one.catalog.known,...two.catalog.known}};
  assert.equal(await f.pages(lease.owner),2);
  assert.deepEqual(await resumed.catalogCheckpoint(),{libraryRevision:2});
  assert.deepEqual(await resumed.readSnapshot([LIBRARY_KEY,'shelves']),{books:[...one.books,...two.books],shelves:two.shelves,[LIBRARY_KEY]:full});
  assert.deepEqual(await library.getMetadata([LIBRARY_KEY]),{[LIBRARY_KEY]:full});
  assert.equal((await library.query()).total,2);
  await resumed.set({[LIBRARY_KEY]:full},synced(2));
  assert.equal(await f.pages(lease.owner),0);
  assert.deepEqual(await resumed.get(LIBRARY_KEY),{[LIBRARY_KEY]:full});
  assert.equal((await resumed.catalogCheckpoint()).syncedRevision,2);
  const next=await restorePage('c',2);
  await resumed.commitCatalogPage(next);
  assert.deepEqual(await resumed.get(LIBRARY_KEY),{[LIBRARY_KEY]:{...next.catalog,known:{...full.known,...next.catalog.known}}});
});

test('a failed restore page cannot advance records, cursor, counts, revisions or notifications',async t=>{
  const f=await restoreFixture(t),lease=await f.login('A');
  const one=await restorePage('a'),two=await restorePage('b',1);
  await lease.commitCatalogPage(one);
  two.shelves[0].name='Updated';
  const revision=await lease.revision();
  f.events.length=0;
  const {IDBObjectStore}=await import('fake-indexeddb'),add=IDBObjectStore.prototype.add;
  const fault=t.mock.method(IDBObjectStore.prototype,'add',function(value,key){
    if(this.name==='state'&&key?.[1]==='catalogPage')throw new DOMException('Quota','QuotaExceededError');
    return add.apply(this,arguments);
  });
  await assert.rejects(lease.commitCatalogPage(two),{name:'QuotaExceededError'});
  fault.mock.restore();
  await assert.rejects(lease.commitCatalogPage({...two,expectedLibraryRevision:0}),/Library revision changed/);
  await assert.rejects(lease.commitCatalogPage({...two,after:0}),/cursor/i);
  await assert.rejects(lease.commitCatalogPage({...two,books:[{...two.books[0],id:'a'}]}));
  assert.deepEqual(await lease.readSnapshot([LIBRARY_KEY,'shelves']),{books:one.books,shelves:one.shelves,[LIBRARY_KEY]:one.catalog});
  assert.equal((await createIndexedLibrary(f.db,lease,{keyRange:IDBKeyRange}).query()).total,1);
  assert.equal(await lease.revision(),revision);
  assert.deepEqual(await lease.catalogCheckpoint(),{libraryRevision:1});
  assert.deepEqual(f.events,[]);
  assert.equal(await lease.commitCatalogPage(two),2);
});

test('only the active account can append its restore pages and clearing one catalog preserves the other',async t=>{
  const f=await restoreFixture(t),guest=await f.open(),a=await restorePage('a'),b=await restorePage('b',0,'B');
  await guest.migrate();
  await assert.rejects(guest.commitCatalogPage(a));
  const first=await f.login('A');
  await assert.rejects(first.commitCatalogPage(b));
  await first.commitCatalogPage(a);
  const second=await f.login('B');
  await assert.rejects(first.commitCatalogPage(await restorePage('next',1)),/scope/i);
  await second.commitCatalogPage(b);
  assert.deepEqual(await second.get(LIBRARY_KEY),{[LIBRARY_KEY]:b.catalog});
  await second.remove(LIBRARY_KEY);
  assert.equal(await f.pages(second.owner),0);
  assert.deepEqual(await second.get(LIBRARY_KEY),{});
  assert.equal(await f.pages(first.owner),1);
  assert.deepEqual(await (await f.login('A')).get(LIBRARY_KEY),{[LIBRARY_KEY]:a.catalog});
});

test('the open library uses the stored ordinal across gaps, batches and metadata-only changes',async t=>{
  const f=await fixture();
  t.after(()=>f.db.close());
  const lease=await f.open(),store=createRecordStore(lease);
  const original=book('visible'),hidden=book('hidden',{tracked:false});
  await store.replace([book('removed'),original,hidden]);
  await lease.migrate();
  await store.replace([original,hidden]);
  const {createLibrarySnapshotReader}=await import('../src/record-store.mjs');
  const reader=createLibrarySnapshotReader(store);
  const first=await reader.read();
  assert.deepEqual(first.books,[original]);
  const {IDBIndex}=await import('fake-indexeddb'),getAll=IDBIndex.prototype.getAll;
  const ranges=[];
  t.mock.method(IDBIndex.prototype,'getAll',function(...args){
    if(this.name==='membership')ranges.push(args[0].lower);
    return getAll.apply(this,args);
  });
  const more=[book('a'),book('b')];
  for(const item of more)await store.enroll(item.url,()=>({book:item}));
  // No invalidation is necessary. The database may be ahead of the channel.
  const next=await reader.read([],{full:false});
  assert.deepEqual(next.books,[original,...more]);
  assert.equal(next.books[0],first.books[0]);
  assert.equal(first.books.length,1);
  assert.deepEqual(ranges,[[lease.owner,3]]);
  await lease.set({coverStatuses:{a:{state:'ready'}}});
  const covers=await reader.read(['coverStatuses'],{full:false});
  assert.equal(covers.coverStatuses.a.state,'ready');
  assert.equal(covers.books[2],next.books[2]);
  assert.equal(ranges.length,1);
  const renamed={...original,title:'Missed'};
  await store.update(renamed,original);
  const edited=await reader.read([],{full:false});
  assert.deepEqual(edited.books,[renamed,...more]);
  assert.equal(edited.books[2],next.books[2]);
  assert.equal(ranges.length,1,'a single edit reads only its row');
  assert.deepEqual((await reader.read()).books,edited.books);
  assert.deepEqual(ranges.at(-1),[lease.owner]);
});

test('structural edits and missed rewrites replace stale view rows and preserve membership order',async t=>{
  const f=await fixture();
  t.after(()=>f.db.close());
  const lease=await f.open(),store=createRecordStore(lease);
  const a=book('a'),b=book('b'),c=book('c');
  await store.replace([a,b,c]);
  await lease.migrate();
  const {createLibrarySnapshotReader}=await import('../src/record-store.mjs');
  const reader=createLibrarySnapshotReader(store);
  const initial=await reader.read();
  const a1={...a,title:'A1'},b1={...b,title:'B1'};
  await store.update(a1,a);await store.update(b1,b);
  reader.invalidate({[bookKey('b')]:{newValue:book('bogus')}});
  const current=async()=> (await reader.read([],{full:false})).books;
  assert.deepEqual(await current(),[a1,b1,c]);
  await store.replace([c,b1,a1]);
  assert.deepEqual(await current(),[c,b1,a1]);
  await store.replace([c,{...b1,tracked:false},a1]);
  assert.deepEqual(await current(),[c,a1]);
  await store.replace([b1,a1]);
  assert.deepEqual(await current(),[b1,a1]);
  await store.replace([b1,a1,{...c,title:'Re-added'}]);
  assert.deepEqual(await current(),[b1,a1,{...c,title:'Re-added'}]);
  assert.deepEqual(initial.books,[a,b,c]);
});

test('a routed revision reads cutover and baseline together and rejects a changed epoch',async()=>{
  const f=await fixture();
  try{
    const lease=await f.open();
    assert.equal(await lease.revision(),null);
    await lease.migrate();
    await createRecordStore(lease).replace([book('a')]);
    let reads=0,transactions=0,change=false;
    const get=f.raw.get,transaction=f.db.transaction.bind(f.db);
    f.raw.get=keys=>{reads++;return get(keys);};
    f.db.transaction=(...args)=>{
      const tx=transaction(...args);
      transactions++;
      tx.addEventListener('complete',()=>{if(change)f.data[ACCOUNT_EPOCH_KEY]='guest-2';});
      return tx;
    };
    assert.ok(await lease.revision()>0);
    assert.equal(transactions,1);
    assert.equal(reads,2);
    change=true;
    await assert.rejects(lease.revision(),/scope changed/i);
    await assert.rejects(lease.revision(),/scope changed/i);
    assert.equal(transactions,2,'a stale lease cannot start a snapshot');
  }finally{f.db.close();}
});

test('routed searches use one guarded snapshot and reject an epoch change before returning',async()=>{
  const f=await fixture();
  try{
    const lease=await f.open();await lease.migrate();
    await createRecordStore(lease).replace([book('needle')]);
    let reads=0,transactions=0,change=false;
    const get=f.raw.get,transaction=f.db.transaction.bind(f.db);
    f.raw.get=keys=>{reads++;return get(keys);};
    f.db.transaction=(...args)=>{
      const tx=transaction(...args);
      transactions++;
      tx.addEventListener('complete',()=>{if(change)f.data[ACCOUNT_EPOCH_KEY]='guest-2';});
      return tx;
    };
    assert.equal((await lease.queryPage({search:'needle'})).total,1);
    assert.equal(transactions,1);
    assert.equal(reads,2,'one scope check before and after the snapshot');
    change=true;
    await assert.rejects(lease.queryPage({search:'needle'}),/scope changed/i);
  }finally{f.db.close();}
});

test('an unfinished or unknown cutover cannot return even cached search results',async()=>{
  const f=await fixture();
  try{
    const lease=await f.open();await lease.migrate();
    await createRecordStore(lease).replace([book('needle')]);
    assert.equal((await lease.queryPage({search:'needle'})).total,1);
    for(const [version,phase,error] of [[1,'copied',/awaiting recovery/],[2,'complete',/Unsupported/]]){
      const tx=f.db.transaction('state','readwrite');
      tx.objectStore('state').put({version,phase},['guest','migration']);
      await assert.rejects(lease.queryPage({search:'needle'}),error);
      if(version===1)assert.equal(await lease.revision(),null);
      else await assert.rejects(lease.revision(),error);
    }
  }finally{f.db.close();}
});

test('page query requires cutover and returns global counts and shelf metadata without membership reads',async()=>{
  const f=await fixture();
  try{
    const lease=await f.open();
    await assert.rejects(async()=>lease.queryPage({}),/migration required/);
    await lease.migrate();
    const shelves=[{id:'reading',name:'Reading'},{id:'other',name:'Other'}];
    const books=Array.from({length:38},(_,i)=>book(String(i),{lastOpenedAt:i,shelfId:i%2?'reading':'other'}));
    await createRecordStore(lease).replace(books,{shelves});
    const transaction=f.db.transaction.bind(f.db);
    f.db.transaction=(...args)=>{
      const tx=transaction(...args),store=tx.objectStore('records'),index=store.index.bind(store);
      store.index=name=>{
        assert.notEqual(name,'membership','ordinary pages must never scan the library');
        return index(name);
      };
      return tx;
    };
    const result=await lease.queryPage({category:'reading',page:2,pageSize:10});
    assert.deepEqual(result.items.map(b=>b.id),['17','15','13','11','9','7','5','3','1']);
    assert.deepEqual(result.shelves,shelves);
    assert.deepEqual(result.categoryCounts,{reading:19,other:19});
    assert.equal(result.readingCounts.all,38);
    assert.equal(result.total,19);
    const reset=await lease.queryPage({category:'removed',source:'web',page:3});
    assert.equal(reset.page,1);
    assert.equal(reset.total,38);
    f.data[ACCOUNT_EPOCH_KEY]='guest-2';
    await assert.rejects(lease.queryPage({}),/scope changed/i);
  }finally{f.db.close();}
});

test('substring search narrows by indexed filters, reuses candidates only at the same revision',async()=>{
  const f=await fixture();
  try{
    const lease=await f.open();await lease.migrate();
    const store=createRecordStore(lease),first=book('a',{title:'Needle'}),other=book('b',{title:'Needle',readingStatus:'finished'});
    await store.replace([first,other]);
    let scans=0;
    const transaction=f.db.transaction.bind(f.db);
    f.db.transaction=(...args)=>{
      const tx=transaction(...args),store=tx.objectStore('records'),index=store.index.bind(store);
      store.index=name=>{
        assert.notEqual(name,'membership');
        assert.notEqual(name,'status');
        return index(name);
      };
      const state=tx.objectStore('state'),getAll=state.getAll.bind(state);
      state.getAll=range=>{
        assert.deepEqual(range.lower.slice(1),['search','unread']);
        scans++;return getAll(range);
      };
      return tx;
    };
    const search=text=>lease.queryPage({readingView:'unread',search:text});
    assert.deepEqual((await search('nee')).items,[first]);
    assert.deepEqual((await search('NEED')).items,[first]);
    assert.equal(scans,1);
    await store.update({...first,title:'Revised'},first);
    assert.equal((await search('needle')).total,0);
    assert.equal(scans,2);
  }finally{f.db.close();}
});

test('recovery batches follow membership ordinals past gaps without skipping the last row',async()=>{
  const f=await fixture();
  try{
    const lease=await f.open();await lease.migrate();
    const books=Array.from({length:15},(_,i)=>book(String(i)));
    const library=createIndexedLibrary(f.db,lease,{keyRange:IDBKeyRange});
    await library.mutate({puts:books});
    await library.mutate({deletes:['3','8']});
    let after=-1,seen=[];
    do{
      const batch=await lease.recoveryBatch(after,4);
      assert.ok(batch.books.length<=4);
      seen.push(...batch.books.map(b=>b.id));
      after=batch.next;
    }while(after!==null);
    assert.deepEqual(seen,books.map(b=>b.id).filter(id=>id!=='3'&&id!=='8'));
    await assert.rejects(lease.recoveryBatch(-1,0),/Invalid/);
  }finally{f.db.close();}
});
