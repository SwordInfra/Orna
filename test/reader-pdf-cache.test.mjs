import assert from 'node:assert/strict';
import test from 'node:test';
import {IDBFactory,IDBObjectStore} from 'fake-indexeddb';
import {clearPdfCache,prepareCachedPdf,readCachedPdf} from '../src/reader/pdf-cache.mjs';
import {pdfStream} from '../src/reader/mime.mjs';

const cloudKey='k'.repeat(43),cacheVersion='v'.repeat(42)+'A';
const record={recordId:'book',createdAt:1,tracked:true,sourceKind:'cloud',cacheVersion};
const book={id:record.recordId,tracked:true,firstOpenedAt:record.createdAt};
const cloud={key:cloudKey,cacheVersion};
const stream={source:'https://example.org/x.pdf?private=query#page=3'};
const bytes=()=>new TextEncoder().encode('%PDF-archive');
function fixture(t){
  const storage=new IDBFactory();
  globalThis.indexedDB=storage;
  t.after(()=>{delete globalThis.indexedDB;});
  let downloads=0;
  const download=async()=>{downloads++;return bytes();};
  const open=(options={},limits)=>readCachedPdf({accessId:'session',record,stream,cloudKey,download,current:async()=>true,...options},limits);
  const save=async(options,limits)=>{
    const result=await open(options,limits);
    structuredClone(result.bytes,{transfer:[result.bytes.buffer]}); // PDF.js takes ownership.
    await result.save?.();
  };
  return {storage,open,save,count:()=>downloads};
}

test('an authorized version survives PDF.js transfer and reload, with separate account, book and incarnation bindings',async t=>{
  const f=fixture(t);
  await f.save();
  assert.deepEqual((await f.open()).bytes,bytes());
  assert.equal(f.count(),1);
  for(const options of [{accessId:'another'},{record:{...record,recordId:'new'}},{record:{...record,createdAt:2}},
    {cloudKey:'A'.repeat(43)},{record:{...record,cacheVersion:'B'.repeat(42)+'I'}}]){
    await f.open(options);
  }
  assert.equal(f.count(),6);
});

test('preparation only reads a matching cloud version for the same session and enrollment',async t=>{
  const f=fixture(t);
  await f.save();
  const read=t.mock.method(Blob.prototype,'arrayBuffer');
  const verified=t.mock.fn();
  for(const args of [['other',book,cloud],['session',{...book,tracked:false},cloud],
    ['session',{...book,firstOpenedAt:2},cloud],['session',book,{key:cloudKey}],
    ['session',book,{...cloud,key:'A'.repeat(43)}],['session',book,{...cloud,cacheVersion:'C'.repeat(43)}]]){
    assert.equal(await prepareCachedPdf(...args,verified),undefined);
  }
  assert.equal(read.mock.callCount(),0);
  assert.equal(verified.mock.callCount(),0);
  assert.deepEqual(await prepareCachedPdf('session',book,cloud,verified),bytes());
  assert.equal(verified.mock.callCount(),1);
});

test('the canvas binding covers the verified bytes and invalidation epoch even at the same version',async t=>{
  const f=fixture(t),proofs=[];
  const read=()=>prepareCachedPdf('session',book,cloud,value=>proofs.push(value));
  const replacement=await f.open({download:async()=>new TextEncoder().encode('%PDF-changed')});
  await f.save();
  await read();await read();
  assert.ok(proofs[0]);
  assert.equal(proofs[0],proofs[1]);
  await replacement.save();
  assert.equal(new TextDecoder().decode(await read()),'%PDF-changed');
  assert.notEqual(proofs[1],proofs[2]);
  await clearPdfCache('session',book.id);
  assert.equal(await read(),undefined);
  assert.equal(proofs.length,3);
  await f.save();
  assert.deepEqual(await read(),bytes());
  assert.notEqual(proofs[0],proofs[3]);
});

test('prepared bytes still require a live book and cannot bypass cancellation or explicit refusal',async t=>{
  const f=fixture(t),prepared=async()=>bytes();
  assert.deepEqual(await f.open({prepared}),{bytes:bytes(),hit:true});
  await assert.rejects(f.open({prepared,current:async()=>false}),/无法读取 PDF/);
  const abort=new AbortController();
  await assert.rejects(f.open({prepared,signal:abort.signal,current:async()=>{
    abort.abort();return true;
  }}),{name:'AbortError'});
  await assert.rejects(f.open({prepared:async()=>{throw Error('refused');}}),/refused/);
  assert.equal(f.count(),0);
});

test('an empty handoff falls back to the local cache, but a refusal cannot use it',async t=>{
  const f=fixture(t);
  await f.save();
  assert.deepEqual(await f.open({prepared:async()=>undefined}),{bytes:bytes(),hit:true});
  await assert.rejects(f.open({prepared:async()=>{throw Error('refused');}}),/refused/);
  assert.equal(f.count(),1);
});

test('a missing or malformed grant, guest document or unsupported source cannot populate the cache',async t=>{
  const f=fixture(t);
  for(const options of [{accessId:''},{record:null},{record:{...record,tracked:false}},
    {record:{...record,cacheVersion:undefined}},{record:{...record,cacheVersion:'ticket=secret'}},
    {record:{...record,cacheVersion:undefined},stream:{...stream,etag:'"lock"'}},
    {cloudKey:null,stream:{source:'file:///book.pdf'},record:{...record,sourceKind:undefined}}]){
    assert.equal((await f.open(options)).save,undefined);
  }
  assert.deepEqual(await f.storage.databases(),[]);
  await f.save({current:async()=>false});
  await f.open();
  assert.equal(f.count(),9,'a delayed write cannot recreate a removed record');
});

test('the live browser response must authorize reuse for the same full source URL and strong ETag',async t=>{
  const f=fixture(t);
  async function source(responseHeaders,url=stream.source){
    const info={originalUrl:url,tabId:1,mimeType:'application/pdf',streamUrl:'blob:one-use',responseHeaders};
    const streamInfo=await pdfStream({tabs:{get:async()=>({url})},mimeHandler:{getStreamInfo:async()=>info}});
    return {stream:streamInfo,record:{...record,sourceKind:undefined,cacheVersion:undefined},cloudKey:null};
  }
  await f.save(await source({ETag:'"one"'}));
  await f.open(await source({etag:'"one"'},stream.source.split('#')[0]));
  assert.equal(f.count(),1);
  for(const headers of [{etag:'"two"'},{etag:'W/"one"'},{etag:'"one"','Cache-Control':'private, no-store'},
    {etag:'"one"',vary:'*'},{etag:'"one"','Content-Range':'bytes 0-10/100'},{'Last-Modified':'Wed, 01 Jan 2025 00:00:00 GMT'}]){
    await f.open(await source(headers));
  }
  await f.open(await source({ETag:'"one"'},stream.source.replace('query','other')));
  assert.equal(f.count(),8);
});

test('bounded LRU evicts older PDFs, isolates deletions and reclaims stale account data',async t=>{
  const f=fixture(t),other={record:{...record,recordId:'second'}},another={record:{...record,recordId:'third'}};
  for(const limits of [{maxBooks:2},{maxBytes:bytes().length*2}]){
    const before=f.count();
    await f.save({},limits);await f.save(other,limits);
    await f.open();
    await f.save(another,limits);
    await f.open();await f.open(other);
    assert.equal(f.count()-before,4,'second book was evicted');
    await clearPdfCache('session','book');
    await f.open();await f.open(another);
    assert.equal(f.count()-before,5);
    await f.save(other,limits);
    await clearPdfCache('session');
    await f.open(other);await f.open(another);
    assert.equal(f.count()-before,8);
    await f.save();
    await f.save({accessId:'other-session'});
    await clearPdfCache('session');
    await f.open({accessId:'other-session'});
    assert.equal(f.count()-before,10);
    await clearPdfCache('other-session');
  }
});

test('a deletion during the final authorization check prevents a delayed write even on an empty cache',async t=>{
  const f=fixture(t);
  const stale=await f.open({current:async()=>{
    await clearPdfCache('session','book');
    return true; // A check that started before the deletion may still report success.
  }});
  await stale.save();
  assert.equal((await f.open()).hit,undefined);
});

test('a delayed save after clearing cannot overwrite a re-added book or evict a new account',async t=>{
  const f=fixture(t);
  for(const replacement of [{record:{...record,createdAt:2}},{accessId:'new-session'}]){
    const stale=await f.open();
    await clearPdfCache('session',replacement.record?.recordId);
    await f.save(replacement);
    await stale.save();
    assert.equal((await f.open(replacement)).hit,true);
  }
});

test('unavailable storage and oversize entries fall through, cancellation never starts a download',async t=>{
  const f=fixture(t);
  await f.save({},{maxBytes:1});
  await f.open();
  assert.equal(f.count(),2);
  globalThis.indexedDB={open(){throw new DOMException('disabled','SecurityError');}};
  await f.save();
  assert.deepEqual((await f.open()).bytes,bytes());
  await clearPdfCache('session');
  await assert.rejects(f.open({signal:AbortSignal.abort()}),{name:'AbortError'});
  assert.equal(f.count(),4);
});

test('a revoked binding cannot replay a cached document and a new session reclaims old bytes',async t=>{
  const f=fixture(t);
  await f.save();
  await assert.rejects(f.open({current:async()=>false}),/无法读取 PDF/);
  assert.equal(f.count(),1);
  await f.save({accessId:'new-session'});
  await f.open();
  assert.equal(f.count(),3);
});

test('a corrupt body of the same length falls back to a single authorized read and repairs the cache',async t=>{
  const f=fixture(t);
  await f.save();
  const db=await new Promise((resolve,reject)=>{
    const r=f.storage.open('orna-reader-pdf');
    r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
  });
  const tx=db.transaction('bodies','readwrite');
  tx.objectStore('bodies').put(new Blob([new Uint8Array(bytes().length)]),['session','book']);
  await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
  db.close();
  assert.equal(await prepareCachedPdf('session',book,cloud),undefined);
  await f.save();
  assert.deepEqual((await f.open()).bytes,bytes());
  assert.equal(f.count(),2);
});

test('a quota error rolls back replacement metadata and leaves the reader usable',async t=>{
  const f=fixture(t);
  await f.save();
  const put=IDBObjectStore.prototype.put;
  const mock=t.mock.method(IDBObjectStore.prototype,'put',function(...args){
    if(this.name==='bodies')throw new DOMException('full','QuotaExceededError');
    return put.apply(this,args);
  });
  await f.save({record:{...record,cacheVersion:'A'.repeat(43)}});
  mock.mock.restore();
  assert.deepEqual((await f.open()).bytes,bytes());
  assert.equal(f.count(),2);
});

test('a stale version must not materialize a prefetched blob',async t=>{
  const f=fixture(t);
  await f.save();
  const read=t.mock.method(Blob.prototype,'arrayBuffer');
  await f.open({record:{...record,cacheVersion:'C'.repeat(43)}});
  assert.equal(read.mock.callCount(),0);
  assert.equal(f.count(),2);
});

test('an aborted recency transaction cannot release a cache hit',async t=>{
  const f=fixture(t);
  await f.save();
  const put=IDBObjectStore.prototype.put;
  t.mock.method(IDBObjectStore.prototype,'put',function(...args){
    const request=put.apply(this,args);
    if(this.name==='entries')this.transaction.abort();
    return request;
  });
  const replacement=new TextEncoder().encode('%PDF-replacement');
  const verified=t.mock.fn();
  assert.equal(await prepareCachedPdf('session',book,cloud,verified),undefined);
  assert.equal(verified.mock.callCount(),0);
  const download=t.mock.fn(async()=>replacement);
  const fresh=await f.open({download});
  assert.equal(fresh.hit,undefined);
  assert.equal(download.mock.callCount(),1);
  assert.deepEqual(fresh.bytes,replacement);
});
