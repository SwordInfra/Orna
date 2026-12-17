import test from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory,IDBKeyRange} from 'fake-indexeddb';
import {SCHEMA_KEY} from '../src/data-schema.mjs';
import {LIBRARY_LAYOUT_KEY,openAccountLibrary,libraryStorageKey} from '../src/account-library-storage.mjs';
import {requestSchemaReady} from '../src/schema-page.mjs';
const event=()=>{const listeners=[];return {addListener:f=>listeners.push(f),emit:(...args)=>listeners.forEach(f=>f(...args))};};
const sender={id:'test',url:'chrome-extension://test/src/library.html'};
function fixture(data,hold=false){
  let unblock;const gate=new Promise(r=>unblock=r);if(!hold)unblock();
  const reads=[],writes=[],network=[],alarms=[];
  const runtime={id:'test',getURL:p=>'chrome-extension://test/'+p,onMessage:event(),onInstalled:event(),onStartup:event()};
  globalThis.chrome={runtime,storage:{local:{
    async get(k){reads.push(k);if(k===null){await gate;return structuredClone(data);}return Object.fromEntries((Array.isArray(k)?k:[k]).filter(k=>Object.hasOwn(data,k)).map(k=>[k,structuredClone(data[k])]));},
    async set(p){writes.push(p);Object.assign(data,structuredClone(p));},async remove(k){for(const key of Array.isArray(k)?k:[k])delete data[key];},async setAccessLevel({accessLevel}){assert.equal(accessLevel,'TRUSTED_CONTEXTS');}
  },onChanged:event()},permissions:{onAdded:event(),onRemoved:event(),contains:async()=>false},
  extension:{isAllowedFileSchemeAccess:async()=>false},alarms:{create:async n=>alarms.push(n),onAlarm:event()},
  tabs:{onUpdated:event(),onActivated:event(),onRemoved:event(),query:async()=>[],create:async()=>{}}};
  const descriptors=new Map(['indexedDB','IDBKeyRange','BroadcastChannel'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]));
  const locksDescriptor=Object.getOwnPropertyDescriptor(navigator,'locks');
  // A fresh database is not necessary between these startup cases: the
  // unsupported-schema case must never reach the library.
  globalThis.indexedDB=new IDBFactory();globalThis.IDBKeyRange=IDBKeyRange;
  globalThis.BroadcastChannel=class{postMessage(){}close(){}};
  const tails=new Map();
  Object.defineProperty(navigator,'locks',{configurable:true,value:{request(name,options,fn){
    const work=(tails.get(name)||Promise.resolve()).then(()=>fn({name,mode:options.mode}));tails.set(name,work.catch(()=>{}));return work;
  }}});
  const original=globalThis.fetch;globalThis.fetch=async u=>{network.push(u);throw Error('unexpected network');};
  const send=(namespace,type,extra={})=>new Promise(resolve=>runtime.onMessage.emit({namespace,type,...extra},sender,resolve));
  return {send,unblock,reads,writes,network,alarms,restore:()=>{globalThis.fetch=original;delete globalThis.chrome;
    for(const [key,descriptor] of descriptors)if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];
    if(locksDescriptor)Object.defineProperty(navigator,'locks',locksDescriptor);else delete navigator.locks;}};
}
test('worker gates concurrent page, record, account and cloud requests until schema is ready',async()=>{
  const data={},f=fixture(data,true);
  try{
    await import('../src/background.js?schema-pending');
    const requests=[f.send('orna-schema','ready'),f.send('weblibrary','create-category',{name:'Archive'}),f.send('swordlab-account','local-status'),f.send('orna-cloud','snapshot'),f.send('orna-pdf-storage','snapshot')];
    chrome.permissions.onAdded.emit();chrome.alarms.onAlarm.emit({name:'orna-cloud-settings'});
    await new Promise(r=>setTimeout(r,20));
    assert.deepEqual(f.writes,[]);assert.deepEqual(f.network,[]);assert.deepEqual(f.alarms,[]);
    assert.deepEqual(f.reads,[null]);
    f.unblock();
    const values=await Promise.all(requests);
    assert.equal(values[0].ok,true);assert.equal(values[2].ok,true);
    for(const index of [1,3,4])assert.equal(values[index].ok,false);
    assert.equal(data[SCHEMA_KEY],1);assert.equal(data[LIBRARY_LAYOUT_KEY].version,1);
    const lease=await openAccountLibrary(chrome.storage.local);
    const created=await f.send('weblibrary','create-category',{name:'Archive',accessId:lease.accessId});
    assert.equal(created.ok,true);
    assert.ok(data[libraryStorageKey('guest','shelves')].some(s=>s.name==='Archive'));
    assert.equal(data.shelves,undefined);
    assert.equal((await f.send('orna-cloud','snapshot',{accessId:lease.accessId})).ok,true);
    assert.equal((await f.send('orna-pdf-storage','snapshot',{accessId:lease.accessId})).ok,true);
    assert.deepEqual(f.writes[0],{[SCHEMA_KEY]:1});
  }finally{f.restore();}
});
test('unsupported schema fails closed for all entry points and preserves bytes',async()=>{
  const data={[SCHEMA_KEY]:99,bookIndex:[],shelves:[{id:'reading',name:'Reading'}]},before=structuredClone(data),f=fixture(data);
  try{
    await import('../src/background.js?schema-newer');
    const results=await Promise.all([f.send('orna-schema','ready'),f.send('weblibrary','create-category',{name:'Archive'}),f.send('swordlab-account','local-status'),f.send('orna-cloud','snapshot'),f.send('orna-pdf-storage','retry',{bookId:'a'})]);
    assert.ok(results.every(r=>r.ok===false));assert.deepEqual(data,before);assert.deepEqual(f.writes,[]);assert.deepEqual(f.network,[]);assert.deepEqual(f.alarms,[]);
  }finally{f.restore();}
});
test('page readiness calls the sole migration owner and fails closed',async()=>{
  const calls=[];const api={runtime:{sendMessage:async m=>{calls.push(m);return {ok:true,version:1};}}};
  await requestSchemaReady(api);assert.deepEqual(calls,[{namespace:'orna-schema',type:'ready'}]);
  api.runtime.sendMessage=async()=>({ok:false});await assert.rejects(requestSchemaReady(api));
  api.runtime.sendMessage=async()=>{throw Error('worker unavailable');};await assert.rejects(requestSchemaReady(api));
});

test('normal-tab account callback and cancellation wait for schema readiness',async()=>{
  const {installAccountBackground}=await import('../src/account-background.mjs');
  for(const fail of [false,true]){
    let release;
    const gate=new Promise((resolve,reject)=>release=()=>fail?reject(Error('schema unavailable')):resolve());
    const reads=[];
    const api={runtime:{onMessage:event()},tabs:{onUpdated:event(),onRemoved:event()},
      storage:{local:{},session:{get:async key=>{reads.push(key);return {};}}}};
    installAccountBackground(api,()=>{},()=>{throw Error('unexpected network');},()=>gate);
    api.tabs.onUpdated.emit(7,{url:'https://swordlab.dev/account/?transport=tab#orna-callback=test'},{});
    api.tabs.onRemoved.emit(7);
    await new Promise(r=>setImmediate(r));
    assert.deepEqual(reads,[]);
    release();
    await new Promise(r=>setImmediate(r));
    assert.equal(reads.length,fail?0:2);
  }
});

test('committed startup skips all 10000 account-owned record payloads on storage with getKeys',async()=>{
  const data={[SCHEMA_KEY]:1,[LIBRARY_LAYOUT_KEY]:{version:1,legacyOwner:null}};
  for(let i=0;i<10000;i++)data[libraryStorageKey(i%2?'account:A':'guest','book:'+i)]={id:String(i),title:'Book '+i};
  const f=fixture(data);
  chrome.storage.local.getKeys=async()=>Object.keys(data);
  try{
    await import('../src/background.js?scoped-startup-fast-path');
    assert.equal((await f.send('orna-schema','ready')).ok,true);
    assert.equal(f.reads.filter(keys=>keys===null).length,0);
    assert.ok(f.reads.flat().every(key=>!key.startsWith('ornaLibrary:')));
    assert.equal(Object.keys(data).filter(key=>key.startsWith('ornaLibrary:')).length,10000);
  }finally{f.restore();}
});
