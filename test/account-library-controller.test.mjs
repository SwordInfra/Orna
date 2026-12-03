import test from 'node:test';
import assert from 'node:assert/strict';
import {ACCOUNT_KEY,ACCOUNT_EPOCH_KEY,createAccountClient} from '../src/account-client.mjs';
import {initializeAccountLibraries,openAccountLibrary} from '../src/account-library-storage.mjs';
import {createScopedLibraryController} from '../src/library-controller.mjs';
import {createAccountLibraryRouter} from '../src/account-library-router.mjs';
import {createPageLibrary} from '../src/page-library.mjs';
import {validateCoverJob} from '../src/cover-job-access.mjs';
import {createScopedCoverCache} from '../src/scoped-cover-cache.mjs';
async function coverJobAccess(raw,message,{cache}={}){const lease=await openAccountLibrary(raw);await validateCoverJob(lease,createRecordStore(lease),message);return {lease,cache:createScopedCoverCache(lease,cache)};}
import {createRecordStore} from '../src/record-store.mjs';

const event=()=>{const listeners=new Set();return {addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn),emit:(...args)=>[...listeners].map(fn=>fn(...args))};};
function fixture(){
  const data={},opened=[],covers=new Map(),changed=event(),session={};
  const storage=values=>({
    get:async keys=>structuredClone(keys===null?values:Object.fromEntries((Array.isArray(keys)?keys:[keys]).filter(k=>Object.hasOwn(values,k)).map(k=>[k,values[k]]))),
    set:async patch=>{const changes={};for(const [key,value] of Object.entries(patch)){changes[key]={oldValue:values[key],newValue:value};values[key]=structuredClone(value);}if(values===data)changed.emit(changes,'local');},
    remove:async keys=>{for(const key of Array.isArray(keys)?keys:[keys])delete values[key];}
  });
  const raw=storage(data);
  const browser={runtime:{id:'test',getURL:p=>'chrome-extension://test/'+p,onMessage:event(),onInstalled:event(),onStartup:event()},
    storage:{local:raw,session:storage(session),onChanged:changed},
    tabs:{onUpdated:event(),onActivated:event(),onRemoved:event(),query:async()=>[],create:async options=>opened.push(options)},
    permissions:{onAdded:event(),onRemoved:event(),contains:async()=>false},
    extension:{isAllowedFileSchemeAccess:async()=>true},alarms:{onAlarm:event()}};
  const login=(id,epoch)=>raw.set({[ACCOUNT_KEY]:{user:{id,name:id,email:id+'@test.invalid'},token:(id==='A'?'a':'b').repeat(43),refreshToken:'r'.repeat(43),scope:'device:'+id,expiresAt:Date.now()+3600000},[ACCOUNT_EPOCH_KEY]:epoch});
  const cache={getCoverBlob:async k=>covers.get(k),putCover:async(k,v)=>covers.set(k,v),removeCover:async k=>covers.delete(k)};
  const fetcher=async()=>{throw Error('offline');};
  const client=createAccountClient(browser,fetcher);
  const open=async()=>{const controller=await createScopedLibraryController(browser,client,{fetcher,cache});await controller.ready;return controller;};
  const send=(controller,type,fields={},sender={id:'test',url:'chrome-extension://test/src/library.html'})=>new Promise(resolve=>browser.runtime.onMessage.emit({namespace:'weblibrary',accessId:controller.accessId,type,...fields},sender,resolve));
  return {data,raw,browser,login,client,open,send,opened,cache};
}

test('scoped worker commands and backups isolate accounts and reject stale page commands',async()=>{
  const f=fixture();await initializeAccountLibraries(f.raw);await f.login('A','a1');
  const a=await f.open();
  const created=await f.send(a,'create-category-and-enroll',{url:'file:///tmp/private-a.pdf',title:'A secret',name:'A private category'});
  assert.equal(created.ok,true);
  const id=created.book.id;
  assert.equal((await f.send(a,'export-backup')).backup.records[0].title,'A secret');
  assert.equal((await f.send(a,'open-record',{bookId:id})).ok,true);
  assert.ok(f.opened.some(t=>t.url.startsWith('file:///tmp/private-a.pdf')));
  await f.client.signOut();a.dispose();
  const guest=await f.open();
  assert.equal((await f.send(guest,'export-backup')).backup.records.length,0);
  assert.equal((await f.send(guest,'open-record',{bookId:id})).ok,false);
  assert.equal((await f.send(a,'enroll-link',{url:'https://example.test/old-command'})).ok,false);
  assert.equal((await f.send(guest,'enroll-link',{url:'https://example.test/guest',title:'Guest'})).ok,true);
  assert.equal((await f.send(guest,'export-backup')).backup.records.length,1);
  guest.dispose();await f.login('B','b1');
  const b=await f.open();
  assert.equal((await f.send(b,'export-backup')).backup.records.length,0);
  assert.equal((await f.send(b,'open-record',{bookId:id})).ok,false);
  assert.equal((await f.send(b,'enroll-link',{url:'https://example.test/foreign'},{id:'foreign',url:'https://example.test'})).ok,false);
  b.dispose();await f.login('A','a2');
  const restored=await f.open();
  const backup=(await f.send(restored,'export-backup')).backup;
  assert.equal(backup.records[0].id,id);
  assert.equal(backup.records[0].title,'A secret');
  assert.equal(backup.categories.some(s=>s.name==='A private category'),true);
  assert.equal((await f.send(a,'remove-book',{bookId:id})).ok,false);
  assert.equal((await f.send(restored,'export-backup')).backup.records.length,1);
  restored.dispose();
});

test('offscreen jobs require the original session access ID and existing record, including equal IDs in different accounts',async()=>{
  const f=fixture();await initializeAccountLibraries(f.raw);await f.login('A','a1');
  const a=await openAccountLibrary(f.raw);
  const book={id:'same',tracked:true,kind:'web',url:'https://example.test/a',title:'A'};
  await createRecordStore(a).replace([book]);
  const job={type:'render-cover',accessId:a.accessId,book};
  const access=await coverJobAccess(f.raw,job,{cache:f.cache});
  await access.cache.putCover(book.id,new Blob(['A']));
  await f.client.signOut();
  await assert.rejects(coverJobAccess(f.raw,job,{cache:f.cache}),/scope/i);
  await assert.rejects(access.cache.putCover(book.id,new Blob(['late'])),/scope/i);
  await f.login('B','b1');const b=await openAccountLibrary(f.raw);
  const bbook={...book,url:'https://example.test/b',title:'B'};
  await createRecordStore(b).replace([bbook]);
  await assert.rejects(coverJobAccess(f.raw,{...job,accessId:b.accessId},{cache:f.cache}),/record/i);
  await assert.rejects(coverJobAccess(f.raw,{type:'render-cover',book:bbook},{cache:f.cache}),/scope/i);
  const baccess=await coverJobAccess(f.raw,{type:'render-cover',book:bbook,accessId:b.accessId},{cache:f.cache});
  assert.equal(await baccess.cache.getCoverBlob('same'),undefined);
  await baccess.cache.putCover('same',new Blob(['B']));
  await f.login('A','a2');const again=await openAccountLibrary(f.raw);
  const restored=await coverJobAccess(f.raw,{...job,accessId:again.accessId},{cache:f.cache});
  assert.equal(await (await restored.cache.getCoverBlob('same')).text(),'A');
});


test('worker event router replaces the entire controller; open pages invalidate before old messages can be reused',async()=>{
  const f=fixture();await initializeAccountLibraries(f.raw);await f.login('A','a1');
  const router=createAccountLibraryRouter(f.browser,f.client,{schemaReadyPromise:Promise.resolve(1),fetcher:async()=>{throw Error('offline');},cache:f.cache});
  f.browser.runtime.sendMessage=message=>new Promise(resolve=>f.browser.runtime.onMessage.emit(message,{id:'test',url:'chrome-extension://test/src/library.html'},resolve));
  let cleared=0;
  const page=await createPageLibrary(f.browser,{invalidate:()=>cleared++,cache:f.cache});
  const created=await page.send({namespace:'weblibrary',type:'enroll-link',url:'https://example.test/a',title:'A secret'});
  assert.equal(created.ok,true);
  const id=created.book.id;
  assert.equal((await createRecordStore(page.api.storage.local).get(id)).title,'A secret');
  const scope=await openAccountLibrary(f.raw);
  const old={namespace:'weblibrary',type:'export-backup',accessId:scope.accessId};
  const stale=await f.browser.runtime.sendMessage(old);
  assert.equal(stale.backup.records[0].title,'A secret');
  await f.client.signOut();
  assert.equal(cleared,1,'remove old views synchronously on account transition event');
  await assert.rejects(page.send({namespace:'weblibrary',type:'export-backup'}),/scope/i);
  assert.equal((await f.browser.runtime.sendMessage(old)).ok,false);
  const guest=await createPageLibrary(f.browser,{invalidate:()=>{},cache:f.cache});
  assert.equal((await guest.send({namespace:'weblibrary',type:'export-backup'})).backup.records.length,0);
  await f.login('B','b1');
  const b=await createPageLibrary(f.browser,{invalidate:()=>{},cache:f.cache});
  assert.equal((await b.send({namespace:'weblibrary',type:'open-record',bookId:id})).ok,false);
  await f.login('A','a2');
  const again=await createPageLibrary(f.browser,{invalidate:()=>{},cache:f.cache});
  assert.equal((await again.send({namespace:'weblibrary',type:'export-backup'})).backup.records[0].title,'A secret');
  const access=await f.browser.runtime.sendMessage({...old,namespace:'orna-cover-access',type:'check'});
  assert.equal(access.ok,false);
  for(const p of [page,guest,b,again])p.dispose();
  router.dispose();
});

test('page discards an in-flight response when logout occurs after dispatch',async()=>{
  const f=fixture();await initializeAccountLibraries(f.raw);await f.login('A','a1');
  let release,entered;const gate=new Promise(r=>release=r),started=new Promise(r=>entered=r);
  f.browser.runtime.sendMessage=async()=>{entered();await gate;return {ok:true,backup:{records:[{title:'Secret'}]}};};
  let cleared=0;const page=await createPageLibrary(f.browser,{invalidate:()=>cleared++});
  const result=page.send({namespace:'weblibrary',type:'export-backup'});
  const rejected=assert.rejects(result,/scope/i);
  await started;await f.client.signOut();release();await rejected;
  assert.equal(cleared,1);page.dispose();
});

test('page access fails closed before account layout initialization',async()=>{
  const f=fixture();
  await assert.rejects(createPageLibrary(f.browser,{invalidate:()=>{},cache:f.cache}),/layout not initialized/i);
});

test('the new baseline never replays cached legacy cloud rows, even for the same account',async()=>{
  const f=fixture();await f.login('A','a1');
  const {libraryKey,LIBRARY_KEY}=await import('../src/cloud-library.mjs');
  const {libraryStorageKey}=await import('../src/account-library-storage.mjs');
  const payload={kind:'record',source:'web',url:'https://example.test/old',local_id:null,content_hash:null,title:'Old cloud record',category_id:null,reading_status:'unread',created_at:1};
  const key=await libraryKey('A',payload);
  const catalog={userId:'A',mode:'orna_cloud',cursor:1,known:{[key]:{key,payload,revision:1,sequence:1,mutation_id:'11111111-1111-4111-8111-111111111111',updated_at:1}},pending:{},deletes:{}};
  await f.raw.set({[LIBRARY_KEY]:catalog});
  await initializeAccountLibraries(f.raw);
  const router=createAccountLibraryRouter(f.browser,f.client,{schemaReadyPromise:Promise.resolve(1),fetcher:async()=>{throw Error('offline');},cache:f.cache});
  try{
    const lease=await openAccountLibrary(f.raw);
    const result=await f.send(lease,'export-backup');
    assert.equal(result.ok,true);
    assert.deepEqual(result.backup.records,[]);
    assert.deepEqual(f.data[libraryStorageKey('quarantine',LIBRARY_KEY)],catalog);
  }finally{router.dispose();}
});

test('cloud covers download independently, retry without reading the original PDF, and reuse cached JPEGs',async()=>{
  const f=fixture();await initializeAccountLibraries(f.raw);await f.login('A','a1');
  const c=await f.open(),{services:s}=c;
  const books=['first','second'].map(id=>({id,tracked:true,kind:'pdf',type:'online',url:'https://example.test/'+id+'.pdf',title:id,
    cloudPdfMetadata:{userId:'A',coverId:crypto.randomUUID(),pageCount:12},pdfMetadata:{url:'https://example.test/'+id+'.pdf',pageCount:12}}));
  const jpeg=new Blob([new Uint8Array([255,216,255,217])],{type:'image/jpeg'});
  let release,entered;const gate=new Promise(r=>release=r),both=new Promise(r=>entered=r);
  const calls=[];let fail=true,originalReads=0;
  s.pdfStorage.open=async()=>{originalReads++;return null;};
  s.pdfMetadata.restoreCover=async book=>{
    calls.push(book.id);if(calls.length===2)entered();
    await gate;
    if(book.id==='first'&&fail)return false;
    await s.cache.putCover(book.id,jpeg);return true;
  };
  try{
    await s.records.replace(books);
    const jobs=books.map(book=>c.scheduleCover(book,{force:true}));
    let timer;try{await Promise.race([both,new Promise((_,reject)=>timer=setTimeout(()=>reject(Error('cloud cover downloads must overlap')),1500))]);}finally{clearTimeout(timer);release();}
    await Promise.all(jobs);
    const statuses=async()=>(await s.storage.get('coverStatuses')).coverStatuses;
    assert.equal((await statuses()).first.state,'download-error');
    assert.equal((await statuses()).second.state,'ready');
    assert.equal(originalReads,0);
    fail=false;await c.scheduleCover(books[0],{force:true});
    assert.equal((await statuses()).first.state,'ready');
    await c.scheduleCover(books[1],{force:true});
    assert.deepEqual(calls.sort(),['first','first','second']);
    assert.equal(originalReads,0);
  }finally{release();c.dispose();}
});
