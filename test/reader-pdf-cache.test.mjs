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

// Small deterministic blocks keep the LRU and last-block boundary observable.
function ranges(){
  const requests=[];
  const block=(begin,end)=>new Uint8Array(end-begin).fill(begin+1);
  const source={length:14,chunkSize:4,etagHash:'e'.repeat(64)};
  async function read(begin,end){requests.push([begin,end]);return block(begin,end);}
  const options={
    async download(){return Object.freeze({...source,initialData:await read(0,4),read});},
    resume(metadata){assert.deepEqual(metadata,{...source,initialData:block(0,4)});return Object.freeze({...metadata,read});}
  };
  return {options,requests,block};
}

test('range opens retain verified blocks across PDF.js transfers without replaying a partial document as whole',async t=>{
  const f=fixture(t),{options,requests,block}=ranges();
  const opened=await f.open(options);
  assert.equal(opened.hit,false);
  const detach=bytes=>structuredClone(bytes,{transfer:[bytes.buffer]});
  detach(opened.bytes.initialData);
  detach(await opened.bytes.read(12,14));
  await f.open(options); // no first paint yet
  assert.deepEqual(requests,[[0,4],[12,14],[0,4]]);
  await opened.save();
  assert.equal(await prepareCachedPdf('session',book,cloud),undefined);
  const resumed=await f.open(options);
  assert.equal(resumed.hit,false);
  assert.deepEqual(resumed.bytes.initialData,block(0,4));
  assert.deepEqual(await resumed.bytes.read(12,14),block(12,14));
  await resumed.save();
  detach(await resumed.bytes.read(4,8));
  await resumed.save();
  assert.deepEqual(await (await f.open(options)).bytes.read(4,8),block(4,8));
  assert.deepEqual(requests,[[0,4],[12,14],[0,4],[4,8]]);
});

test('range bytes require the same grant and eTag digest, enrollment, live record and session',async t=>{
  const f=fixture(t),{options,requests}=ranges();
  const opened=await f.open(options);
  await opened.bytes.read(4,8);
  await opened.save();
  for(const changed of [{accessId:'another'},{record:{...record,createdAt:9}},
    {cloudKey:'z'.repeat(43)},{record:{...record,cacheVersion:'X'.repeat(43)}},
    {resume:undefined,download:async()=>({...await options.download(),etagHash:'f'.repeat(64)})}]){
    const start=requests.length;
    const next=await f.open({...options,...changed});
    await next.bytes.read(4,8);
    assert.deepEqual(requests.slice(start),[[0,4],[4,8]]);
  }
  const allowed={active:true},controller=new AbortController();
  const same={...options,signal:controller.signal,current:async()=>allowed.active};
  const access=await f.open(same);
  allowed.active=false;
  await assert.rejects(access.bytes.read(4,8),/无法读取/);
  await assert.rejects(f.open(same),/无法读取/);
  controller.abort();
  await assert.rejects(access.bytes.read(4,8),{name:'AbortError'});
});

test('a pending range save cannot revive a cleared record or replace a different cloud version',async t=>{
  const f=fixture(t),{options,requests}=ranges();
  const old=await f.open(options);
  const newer={...options,record:{...record,cacheVersion:'N'.repeat(43)}};
  await (await f.open(newer)).save();
  await old.save();
  await f.open(newer);
  assert.equal(requests.length,2);
  const stale=await f.open(options);
  await clearPdfCache('session',book.id);
  await stale.save();
  await f.open(options);
  assert.equal(requests.length,4);
});

test('sparse LRU retains the head block, charges actual bytes and shares eviction with full snapshots',async t=>{
  const f=fixture(t),{options,requests}=ranges();
  const limited=()=>f.open(options,{maxBytes:10});
  const first=await limited();
  await first.bytes.read(4,8);
  await first.bytes.read(12,14);
  await first.save();
  const warm=await limited();
  await warm.bytes.read(4,8);
  await warm.bytes.read(12,14);
  await warm.bytes.read(8,12);
  await warm.save();
  assert.deepEqual(requests,[[0,4],[4,8],[12,14],[8,12]]);
  const partial=await limited();
  await partial.bytes.read(12,14);
  await partial.bytes.read(4,8);
  assert.deepEqual(requests.slice(4),[[4,8]]);
  await f.save({record:{...record,recordId:'second'}},{maxBooks:1});
  await limited();
  assert.deepEqual(requests.slice(5),[[0,4]]);
});

test('a corrupt block is repaired individually, and a malformed validator never enables persistence',async t=>{
  const f=fixture(t),{options,requests,block}=ranges();
  const invalid=await f.open({...options,download:async()=>({...await options.download(),etagHash:'ticket=secret'})});
  assert.equal(invalid.save,undefined);
  const first=await f.open(options);
  await first.bytes.read(4,8);
  await first.save();
  const db=await new Promise((resolve,reject)=>{
    const r=f.storage.open('orna-reader-pdf');
    r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
  });
  const tx=db.transaction('bodies','readwrite');
  tx.objectStore('bodies').put({hash:'broken',blob:new Blob([new Uint8Array(4)])},['session','book',4]);
  await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
  db.close();
  const repaired=await f.open(options);
  assert.deepEqual(await repaired.bytes.read(4,8),block(4,8));
  await repaired.save();
  await (await f.open(options)).bytes.read(4,8);
  assert.deepEqual(requests,[[0,4],[0,4],[4,8],[4,8]]);
});
