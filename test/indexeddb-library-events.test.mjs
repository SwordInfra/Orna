import test from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory,IDBKeyRange,IDBIndex} from 'fake-indexeddb';
import {openLibraryDatabase} from '../src/indexeddb-library.mjs';
import {openApplicationLibrary} from '../src/application-library.mjs';
import {ACCOUNT_EPOCH_KEY,ACCOUNT_KEY} from '../src/account-client.mjs';
import {LIBRARY_LAYOUT_KEY} from '../src/account-library-storage.mjs';
import {libraryKey,payload} from '../src/cloud-library.mjs';
import {createRecordStore,createLibrarySnapshotReader,bookKey} from '../src/record-store.mjs';

function fixture(){
  const data={[LIBRARY_LAYOUT_KEY]:{version:1},[ACCOUNT_EPOCH_KEY]:'guest-1'};
  const raw={get:async keys=>Object.fromEntries((keys===null?Object.keys(data):Array.isArray(keys)?keys:[keys]).filter(k=>Object.hasOwn(data,k)).map(k=>[k,structuredClone(data[k])])),
    getKeys:async()=>Object.keys(data),
    set:async patch=>Object.assign(data,structuredClone(patch)),
    remove:async keys=>{for(const k of keys)delete data[k];}};
  const tails=new Map(),locks={request(name,options,fn){const work=(tails.get(name)||Promise.resolve()).then(()=>fn({name,mode:options.mode}));tails.set(name,work.catch(()=>{}));return work;}};
  const channels=new Map();
  let drop=false;
  function channelFactory(name){
    const set=channels.get(name)||new Set();channels.set(name,set);
    const channel={onmessage:null,postMessage(value){
      if(!drop)for(const other of set)if(other!==channel)queueMicrotask(()=>other.onmessage?.({data:structuredClone(value)}));
    },close(){set.delete(channel);}};
    set.add(channel);return channel;
  }
  return {raw,data,locks,channelFactory,drop:v=>{drop=v;}};
}
const book={id:'one',url:'https://example.invalid/one.pdf',title:'One',tracked:true,shelfId:'reading',kind:'pdf'};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('post-commit events are precise, account-scoped, recoverable and not emitted for noops or failed mutations',async()=>{
  const f=fixture(),db=await openLibraryDatabase({factory:new IDBFactory()});
  const opened=[];
  const open=async()=>{const lease=await openApplicationLibrary(f.raw,{db,locks:f.locks,keyRange:IDBKeyRange,channelFactory:f.channelFactory});opened.push(lease);return lease;};
  try{
    const writer=await open(),reader=await open(),local=[],remote=[];
    writer.onChanged.addListener((changes,area)=>local.push({changes,area}));
    reader.onChanged.addListener((changes,area)=>remote.push({changes,area}));
    await writer.migrate();await reader.reconcile();local.length=remote.length=0;
    await createRecordStore(writer).replace([book],{ornaCloudProgressV1:{cursor:1}});
    await reader.reconcile();
    assert.equal(local.length,1);assert.equal(remote.length,1);
    assert.deepEqual(remote[0].changes[bookKey(book.id)],{newValue:book});
    assert.deepEqual(remote[0].changes.ornaCloudProgressV1,{newValue:{cursor:1}});
    assert.equal(remote[0].area,'local');
    await writer.set({[bookKey(book.id)]:book});await tick();
    assert.equal(local.length,1);
    await assert.rejects(writer.set({[bookKey('bad')]:{...book,id:'bad'}}),/membership/i);
    assert.equal(local.length,1);
    f.drop(true);await writer.set({[bookKey(book.id)]:{...book,title:'Missed'}});
    assert.equal(remote.length,1);
    await reader.reconcile();assert.equal(remote.at(-1).changes.libraryReset,true);
    assert.equal((await reader.get(bookKey(book.id)))[bookKey(book.id)].title,'Missed');
    f.drop(false);f.data[ACCOUNT_KEY]={token:'a'.repeat(43),expiresAt:Date.now()+3600000,user:{id:'A'}};f.data[ACCOUNT_EPOCH_KEY]='A';
    const other=await open();await other.migrate();await createRecordStore(other).replace([{...book,title:'private A'}]);
    await tick();assert.equal(remote.length,2);
    await assert.rejects(reader.reconcile(),/scope/i);
  }finally{opened.forEach(l=>l.dispose());db.close();}
});
test('revision gap between events causes a complete refresh and does not expose stale payloads',async()=>{
  const f=fixture(),db=await openLibraryDatabase({factory:new IDBFactory()});
  const options={db,locks:f.locks,keyRange:IDBKeyRange,channelFactory:f.channelFactory};
  const writer=await openApplicationLibrary(f.raw,options),reader=await openApplicationLibrary(f.raw,options);
  try{
    await writer.migrate();await reader.reconcile();
    const events=[];reader.onChanged.addListener(changes=>events.push(changes));
    await createRecordStore(writer).replace([book]);await reader.reconcile();events.length=0;
    f.drop(true);await writer.set({[bookKey(book.id)]:{...book,title:'intermediate'}});
    f.drop(false);await writer.set({[bookKey(book.id)]:{...book,title:'final'}});
    await reader.reconcile();assert.equal(events.length,1);assert.equal(events[0].libraryReset,true);
    assert.equal((await reader.get(bookKey(book.id)))[bookKey(book.id)].title,'final');
  }finally{writer.dispose();reader.dispose();db.close();}
});

test('account transition waits for an in-flight library write and invalidates the queued old epoch',async()=>{
  const {createAccountClient}=await import('../src/account-client.mjs');
  const f=fixture(),db=await openLibraryDatabase({factory:new IDBFactory()});
  f.data[ACCOUNT_KEY]={token:'a'.repeat(43),expiresAt:Date.now()+3600000,user:{id:'A'},scope:'device:A'};
  f.data[ACCOUNT_EPOCH_KEY]='A-1';
  const lease=await openApplicationLibrary(f.raw,{db,locks:f.locks,keyRange:IDBKeyRange,channelFactory:f.channelFactory});
  try{
    const store=createRecordStore(lease);
    await store.replace([book]);
    let release,entered;
    const started=new Promise(r=>entered=r),gate=new Promise(r=>release=r);
    const set=f.raw.set;
    f.raw.set=async patch=>{
      if(Object.keys(patch).some(key=>key.startsWith('ornaLibrary:account%3AA:'))){entered();await gate;}
      await set(patch);
    };
    const pending=lease.set({[bookKey(book.id)]:{...book,title:'Last A write'}});
    await started;
    const client=createAccountClient({storage:{local:f.raw},runtime:{id:'fixture'}},async()=>{throw Error('offline');},{locks:f.locks});
    const signOut=client.signOut();
    // Wait until the account operation has requested the epoch lock, not an arbitrary sleep.
    await tick();assert.equal(f.data[ACCOUNT_EPOCH_KEY],'A-1');
    release();
    await pending;await signOut;
    assert.notEqual(f.data[ACCOUNT_EPOCH_KEY],'A-1');
    await assert.rejects(lease.set({[bookKey(book.id)]:{...book,title:'Stale A write'}}),/scope/i);
    assert.equal(f.data['ornaLibrary:account%3AA:book:one'].title,'Last A write');
  }finally{lease.dispose();db.close();}
});

test('an open view reads only appended pages, repairs a missed edit and rejects a stale lease',async t=>{
  const f=fixture(),db=await openLibraryDatabase({factory:new IDBFactory()});
  f.data[ACCOUNT_KEY]={token:'a'.repeat(43),expiresAt:Date.now()+3600000,user:{id:'A'}};
  const options={db,locks:f.locks,keyRange:IDBKeyRange,channelFactory:f.channelFactory};
  const writer=await openApplicationLibrary(f.raw,options);
  await writer.migrate();
  const view=await openApplicationLibrary(f.raw,options),reader=createLibrarySnapshotReader(createRecordStore(view));
  t.after(()=>{writer.dispose();view.dispose();db.close();});
  await reader.read(['shelves']);
  const refreshes=[];
  view.onChanged.addListener(changes=>{
    reader.invalidate(changes);
    refreshes.push(reader.read(['shelves'],{full:!!changes.libraryReset}));
  });
  let rows=0;
  const getAll=IDBIndex.prototype.getAll;
  t.mock.method(IDBIndex.prototype,'getAll',function(...args){
    const req=getAll.apply(this,args);
    if(this.name==='membership')req.addEventListener('success',()=>{rows+=req.result.length;});
    return req;
  });
  async function append(cursor){
    const item={...book,id:String(cursor),url:'https://example.invalid/'+cursor+'.pdf'};
    const p=payload(item),key=await libraryKey('A',p);
    const known={[key]:{key,payload:p,sequence:cursor,revision:1,mutation_id:crypto.randomUUID(),updated_at:1}};
    await writer.commitCatalogPage({after:cursor-1,expectedLibraryRevision:(await writer.catalogCheckpoint()).libraryRevision,
      books:[item],shelves:[{id:'reading',name:'Shelf '+cursor}],catalog:{userId:'A',mode:'orna_cloud',cursor,known}});
    await view.reconcile();
    return refreshes.shift();
  }
  const first=await append(1),second=await append(2),appendRows=rows;
  assert.deepEqual(first.books.map(b=>b.id),['1']);
  assert.deepEqual(second.books.map(b=>b.id),['1','2']);
  assert.equal(second.shelves[0].name,'Shelf 2');
  f.drop(true);
  await writer.set({[bookKey('1')]:{...first.books[0],title:'Missed edit'}});
  f.drop(false);
  const repaired=await append(3);
  assert.deepEqual(repaired.books.map(b=>b.id),['1','2','3']);
  assert.equal(repaired.books[0].title,'Missed edit');
  f.data[ACCOUNT_EPOCH_KEY]='new-session';
  await assert.rejects(reader.read([],{full:false}),/scope/i);
  assert.equal(appendRows,2,'each appended book should be read once');
});

test('restore pages show immediately, share trailing refreshes and never delay manual edits or resets',async t=>{
  const {createViewRefresh}=await import('../src/page-library.mjs');
  const {LIBRARY_KEY}=await import('../src/cloud-library.mjs');
  t.mock.timers.enable({apis:['setTimeout']});
  const calls=[],refresh=createViewRefresh(full=>calls.push(full));
  const page={[LIBRARY_KEY]:{morePages:true}};
  refresh(page);
  assert.deepEqual(calls,[false]);
  for(let i=0;i<50;i++)refresh(page);
  t.mock.timers.tick(499);
  assert.equal(calls.length,1);
  t.mock.timers.tick(1);
  assert.deepEqual(calls,[false,false]);
  refresh(page);
  refresh({[bookKey('one')]:{}});
  assert.deepEqual(calls,[false,false,false]);
  t.mock.timers.tick(500);
  assert.equal(calls.length,3);
  refresh(page);refresh(page);
  refresh({libraryReset:true});
  t.mock.timers.tick(500);
  assert.deepEqual(calls,[false,false,false,false,true]);
  refresh(page);refresh(page);
  refresh({[LIBRARY_KEY]:{}}); // Last page should not wait for the timer.
  assert.equal(calls.length,7);
  t.mock.timers.tick(500);
  assert.equal(calls.length,7);
});
