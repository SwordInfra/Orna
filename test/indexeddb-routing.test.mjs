import test from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory,IDBKeyRange} from 'fake-indexeddb';
import {openLibraryDatabase} from '../src/indexeddb-library.mjs';
import {openRoutedAccountLibrary} from '../src/indexeddb-routing.mjs';
import {libraryStorageKey,LIBRARY_LAYOUT_KEY} from '../src/account-library-storage.mjs';
import {ACCOUNT_KEY,ACCOUNT_EPOCH_KEY} from '../src/account-client.mjs';
import {createRecordStore,BOOK_INDEX,bookKey,identity} from '../src/record-store.mjs';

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
