import test from 'node:test';
import assert from 'node:assert/strict';
import {ACCOUNT_KEY,ACCOUNT_EPOCH_KEY,createAccountClient} from '../src/account-client.mjs';
import {initializeAccountLibraries,openAccountLibrary} from '../src/account-library-storage.mjs';
import {IDBFactory,IDBKeyRange} from 'fake-indexeddb';
import {openLibraryDatabase} from '../src/indexeddb-library.mjs';
import {openApplicationLibrary} from '../src/application-library.mjs';
import {openRoutedAccountLibrary} from '../src/indexeddb-routing.mjs';
import {createWorkerLibrary} from '../src/worker-library.mjs';
import {createScopedLibraryController} from '../src/library-controller.mjs';
import {createAccountLibraryRouter} from '../src/account-library-router.mjs';
import {createPageLibrary} from '../src/page-library.mjs';
import {validateCoverJob} from '../src/cover-job-access.mjs';
import {createScopedCoverCache} from '../src/scoped-cover-cache.mjs';
async function coverJobAccess(f,message,{cache}={}){const lease=await f.openLibrary(f.raw);await validateCoverJob(lease,createRecordStore(lease),message);return {lease,cache:createScopedCoverCache(lease,cache)};}
import {createRecordStore} from '../src/record-store.mjs';
import {libraryKey,LIBRARY_KEY} from '../src/cloud-library.mjs';
import {PDF_STORAGE_KEY} from '../src/cloud-pdf-storage.mjs';
import {cloudReaderUrl} from '../src/reader/route.mjs';

const event=()=>{const listeners=new Set();return {addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn),emit:(...args)=>[...listeners].map(fn=>fn(...args))};};
function lockManager(){
  const tails=new Map();
  return {request(name,options,fn){
    const work=(tails.get(name)||Promise.resolve()).then(()=>fn({name,mode:options.mode}));
    tails.set(name,work.catch(()=>{}));return work;
  }};
}
function fixture(t,openLease=openRoutedAccountLibrary){
  const db=openLibraryDatabase({factory:new IDBFactory()}),locks=lockManager();
  t.after(async()=>(await db).close());
  const openLibrary=createWorkerLibrary(async raw=>openLease(raw,{db:await db,locks,keyRange:IDBKeyRange}));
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
  const open=async()=>{const controller=await createScopedLibraryController(browser,client,{fetcher,cache,openLibrary});await controller.ready;return controller;};
  const send=(controller,type,fields={},sender={id:'test',url:'chrome-extension://test/src/library.html'})=>new Promise(resolve=>browser.runtime.onMessage.emit({namespace:'weblibrary',accessId:controller.accessId,type,...fields},sender,resolve));
  return {data,raw,browser,login,client,open,openLibrary,send,opened,cache};
}

test('scoped worker commands and record storage isolate accounts and reject stale page commands',async t=>{
  const f=fixture(t);await initializeAccountLibraries(f.raw);await f.login('A','a1');
  const read=async()=>createRecordStore(await f.openLibrary(f.raw)).list(['shelves']);
  const a=await f.open();
  const created=await f.send(a,'create-category-and-enroll',{url:'file:///tmp/private-a.pdf',title:'A secret',name:'A private category'});
  assert.equal(created.ok,true);
  const id=created.book.id;
  assert.equal((await read()).books[0].title,'A secret');
  assert.equal((await f.send(a,'open-record',{bookId:id})).ok,true);
  assert.ok(f.opened.some(t=>t.url===created.book.url),'the original file URL opens even offline');
  await f.client.signOut();a.dispose();
  const guest=await f.open();
  assert.equal((await read()).books.length,0);
  assert.equal((await f.send(guest,'open-record',{bookId:id})).ok,false);
  assert.equal((await f.send(a,'enroll-link',{url:'https://example.test/old-command'})).ok,false);
  assert.equal((await f.send(guest,'enroll-link',{url:'https://example.test/guest',title:'Guest'})).ok,true);
  assert.equal((await read()).books.length,1);
  guest.dispose();await f.login('B','b1');
  const b=await f.open();
  assert.equal((await read()).books.length,0);
  assert.equal((await f.send(b,'open-record',{bookId:id})).ok,false);
  assert.equal((await f.send(b,'enroll-link',{url:'https://example.test/foreign'},{id:'foreign',url:'https://example.test'})).ok,false);
  b.dispose();await f.login('A','a2');
  const restored=await f.open();
  const restoredData=await read();
  assert.equal(restoredData.books[0].id,id);
  assert.equal(restoredData.books[0].title,'A secret');
  assert.equal(restoredData.shelves.some(s=>s.name==='A private category'),true);
  assert.equal((await f.send(a,'remove-book',{bookId:id})).ok,false);
  assert.equal((await read()).books.length,1);
  restored.dispose();
});

test('offscreen jobs require the original session access ID and existing record, including equal IDs in different accounts',async t=>{
  const f=fixture(t);await initializeAccountLibraries(f.raw);await f.login('A','a1');
  const a=await f.openLibrary(f.raw);
  const book={id:'same',tracked:true,kind:'web',url:'https://example.test/a',title:'A'};
  await createRecordStore(a).replace([book]);
  const job={type:'render-cover',accessId:a.accessId,book};
  const access=await coverJobAccess(f,job,{cache:f.cache});
  await access.cache.putCover(book.id,new Blob(['A']));
  await f.client.signOut();
  await assert.rejects(coverJobAccess(f,job,{cache:f.cache}),/scope/i);
  await assert.rejects(access.cache.putCover(book.id,new Blob(['late'])),/scope/i);
  await f.login('B','b1');const b=await f.openLibrary(f.raw);
  const bbook={...book,url:'https://example.test/b',title:'B'};
  await createRecordStore(b).replace([bbook]);
  await assert.rejects(coverJobAccess(f,{...job,accessId:b.accessId},{cache:f.cache}),/record/i);
  await assert.rejects(coverJobAccess(f,{type:'render-cover',book:bbook},{cache:f.cache}),/scope/i);
  const baccess=await coverJobAccess(f,{type:'render-cover',book:bbook,accessId:b.accessId},{cache:f.cache});
  assert.equal(await baccess.cache.getCoverBlob('same'),undefined);
  await baccess.cache.putCover('same',new Blob(['B']));
  await f.login('A','a2');const again=await f.openLibrary(f.raw);
  const restored=await coverJobAccess(f,{...job,accessId:again.accessId},{cache:f.cache});
  assert.equal(await (await restored.cache.getCoverBlob('same')).text(),'A');
});


test('worker event router replaces the entire controller; open pages invalidate before old messages can be reused',async t=>{
  const f=fixture(t);await initializeAccountLibraries(f.raw);await f.login('A','a1');
  const router=createAccountLibraryRouter(f.browser,f.client,{schemaReadyPromise:Promise.resolve(1),fetcher:async()=>{throw Error('offline');},cache:f.cache,openLibrary:f.openLibrary});
  f.browser.runtime.sendMessage=message=>new Promise(resolve=>f.browser.runtime.onMessage.emit(message,{id:'test',url:'chrome-extension://test/src/library.html'},resolve));
  let cleared=0;
  const page=await createPageLibrary(f.browser,{invalidate:()=>cleared++,cache:f.cache,openLibrary:f.openLibrary});
  assert.equal(page.signedIn,true);
  const created=await page.send({namespace:'weblibrary',type:'enroll-link',url:'https://example.test/a',title:'A secret'});
  assert.equal(created.ok,true);
  const id=created.book.id;
  assert.equal((await createRecordStore(page.api.storage.local).get(id)).title,'A secret');
  const scope=await f.openLibrary(f.raw);
  const reader=await router.readerSession();
  assert.equal(reader.accessId,scope.accessId);
  assert.deepEqual(Object.keys(reader).sort(),['accessId','assertActive']);
  await reader.assertActive();
  const old={namespace:'weblibrary',type:'rename-record',bookId:id,title:'A secret',accessId:scope.accessId};
  const stale=await f.browser.runtime.sendMessage(old);
  assert.equal(stale.ok,true);
  assert.equal((await createRecordStore(page.api.storage.local).get(id)).title,'A secret');
  await f.client.signOut();
  await assert.rejects(reader.assertActive());
  assert.notEqual((await router.readerSession()).accessId,reader.accessId);
  assert.equal(cleared,1,'remove old views synchronously on account transition event');
  await assert.rejects(page.send({namespace:'weblibrary',type:'open-record',bookId:'missing'}),/scope/i);
  assert.equal((await f.browser.runtime.sendMessage(old)).ok,false);
  const guest=await createPageLibrary(f.browser,{invalidate:()=>{},cache:f.cache,openLibrary:f.openLibrary});
  assert.equal(guest.signedIn,false);
  assert.equal((await createRecordStore(guest.api.storage.local).list()).books.length,0);
  await f.login('B','b1');
  const b=await createPageLibrary(f.browser,{invalidate:()=>{},cache:f.cache,openLibrary:f.openLibrary});
  assert.equal((await b.send({namespace:'weblibrary',type:'open-record',bookId:id})).ok,false);
  await f.login('A','a2');
  const again=await createPageLibrary(f.browser,{invalidate:()=>{},cache:f.cache,openLibrary:f.openLibrary});
  assert.equal((await createRecordStore(again.api.storage.local).get(id)).title,'A secret');
  const access=await f.browser.runtime.sendMessage({...old,namespace:'orna-cover-access',type:'check'});
  assert.equal(access.ok,false);
  for(const p of [page,guest,b,again])p.dispose();
  router.dispose();
});

test('page discards an in-flight response when logout occurs after dispatch',async t=>{
  const f=fixture(t);await initializeAccountLibraries(f.raw);await f.login('A','a1');
  let release,entered;const gate=new Promise(r=>release=r),started=new Promise(r=>entered=r);
  f.browser.runtime.sendMessage=async()=>{entered();await gate;return {ok:true,book:{title:'Secret'}};};
  let cleared=0;const page=await createPageLibrary(f.browser,{invalidate:()=>cleared++,openLibrary:f.openLibrary});
  const result=page.send({namespace:'weblibrary',type:'open-record',bookId:'missing'});
  const rejected=assert.rejects(result,/scope/i);
  await started;await f.client.signOut();release();await rejected;
  assert.equal(cleared,1);page.dispose();
});

test('page access fails closed before account layout initialization',async t=>{
  const f=fixture(t);
  await assert.rejects(createPageLibrary(f.browser,{invalidate:()=>{},cache:f.cache,openLibrary:f.openLibrary}),/layout not initialized/i);
});

test('the new baseline never replays cached legacy cloud rows, even for the same account',async t=>{
  const f=fixture(t);await f.login('A','a1');
  const {libraryKey,LIBRARY_KEY}=await import('../src/cloud-library.mjs');
  const {libraryStorageKey}=await import('../src/account-library-storage.mjs');
  const payload={kind:'record',source:'web',url:'https://example.test/old',local_id:null,content_hash:null,title:'Old cloud record',category_id:null,reading_status:'unread',created_at:1};
  const key=await libraryKey('A',payload);
  const catalog={userId:'A',mode:'orna_cloud',cursor:1,known:{[key]:{key,payload,revision:1,sequence:1,mutation_id:'11111111-1111-4111-8111-111111111111',updated_at:1}},pending:{},deletes:{}};
  await f.raw.set({[LIBRARY_KEY]:catalog});
  await initializeAccountLibraries(f.raw);
  const router=createAccountLibraryRouter(f.browser,f.client,{schemaReadyPromise:Promise.resolve(1),fetcher:async()=>{throw Error('offline');},cache:f.cache,openLibrary:f.openLibrary});
  try{
    const lease=await f.openLibrary(f.raw);
    assert.deepEqual((await createRecordStore(lease).list()).books,[]);
    assert.deepEqual(f.data[libraryStorageKey('quarantine',LIBRARY_KEY)],catalog);
  }finally{router.dispose();}
});

test('cloud covers download independently, retry without reading the original PDF, and reuse cached JPEGs',async t=>{
  const f=fixture(t);await initializeAccountLibraries(f.raw);await f.login('A','a1');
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

test('actual worker router and page adapters keep one authoritative library after cutover',async t=>{
  const {openApplicationLibrary}=await import('../src/application-library.mjs');
  const f=fixture(t);await initializeAccountLibraries(f.raw);await f.login('A','a1');
  const db=await openLibraryDatabase({factory:new IDBFactory()});
  const locks=lockManager();
  const id='legacy';
  const original={id,tracked:true,kind:'web',url:'https://example.test/cutover',title:'Before'};
  await createRecordStore(await openAccountLibrary(f.raw)).replace([original]);
  const channels=new Map();
  function channelFactory(name){
    const peers=channels.get(name)||new Set();channels.set(name,peers);
    const channel={postMessage(value){for(const peer of peers)if(peer!==channel)queueMicrotask(()=>peer.onmessage?.({data:structuredClone(value)}));},close(){peers.delete(channel);}};
    peers.add(channel);return channel;
  }
  const openLibrary=raw=>openApplicationLibrary(raw,{db,locks,keyRange:IDBKeyRange,channelFactory});
  const router=createAccountLibraryRouter(f.browser,f.client,{schemaReadyPromise:Promise.resolve(1),fetcher:async()=>{throw Error('offline');},cache:f.cache,openLibrary:createWorkerLibrary(openLibrary)});
  f.browser.runtime.sendMessage=message=>new Promise(resolve=>f.browser.runtime.onMessage.emit(message,{id:'test',url:'chrome-extension://test/src/library.html'},resolve));
  const page=await createPageLibrary(f.browser,{cache:f.cache,openLibrary,invalidate:()=>{}});
  try{
    const lease=page.api.storage.local,events=[];
    assert.equal(await lease.revision(),null);
    page.api.storage.onChanged.addListener(changes=>events.push(changes));
    const created=await page.send({namespace:'weblibrary',type:'enroll-link',url:original.url,title:'Duplicate'});
    assert.equal(created.ok,true);
    assert.equal(created.added,false);
    assert.equal(created.book.id,id);
    assert.ok(await lease.revision()>0);
    const renamed=await page.send({namespace:'weblibrary',type:'rename-record',bookId:id,title:'After'});
    assert.equal(renamed.ok,true);
    await lease.reconcile();
    assert.equal((await createRecordStore(lease).get(id)).title,'After');
    assert.equal(Object.keys(f.data).some(key=>key.startsWith('ornaLibrary:account%3AA:')),false);
    assert.ok(events.some(changes=>changes.libraryReset||changes['book:'+id]));
    await f.client.signOut();
    await assert.rejects(page.send({namespace:'weblibrary',type:'open-record',bookId:id}),/scope/i);
  }finally{page.dispose();router.dispose();db.close();}
});

test('only a continuous foreground interval after Reader paint counts toward activity and reading status',async t=>{
  const f=fixture(t);await initializeAccountLibraries(f.raw);await f.login('A','a1');
  let now=Date.now(),focused=true,reply;
  t.mock.method(Date,'now',()=>now);
  f.browser.windows={getLastFocused:async()=>({focused,id:2})};
  f.browser.idle={queryState:async()=>'active'};
  f.browser.tabs.query=async()=>[tab];
  f.browser.runtime.sendMessage=async message=>{
    if(message.namespace!=='orna-reader'||message.type!=='reading-sample'||message.tabId!==tab.id)throw Error('Unexpected message');
    if(!reply)throw Error('No receiver before first paint');
    return reply;
  };
  const a=await f.open();t.after(()=>a.dispose());
  const {book}=await f.send(a,'create-category-and-enroll',{url:'file:///tmp/slow.pdf',title:'Slow',name:'Books'});
  const {accessId}=a,tab={id:7,status:'complete',url:book.url};
  const tick=async(ms=30000)=>{
    now+=ms;
    await Promise.all(f.browser.alarms.onAlarm.emit({name:'reading-tick'}));
  };
  const seconds=async()=>(await a.services.storage.get('readingSummary:ALL'))['readingSummary:ALL']?.seconds??0;
  const saved=()=>a.services.records.get(book.id);
  // The HTML tab is complete but the authorisation, download or password prompt is still pending.
  await tick();await tick();
  assert.equal(await seconds(),0,'waiting for the first canvas is not reading');
  assert.equal((await saved()).readSeconds,0);
  const ready={accessId,recordId:book.id,createdAt:book.firstOpenedAt,tabId:tab.id,period:'first'};
  for(const mismatch of [{accessId:'other'},{recordId:'other'},{tabId:8},{createdAt:0},{period:''}]){
    reply={...ready,...mismatch};await tick();await tick();
  }
  reply=ready;await tick();
  reply={...ready,period:'after-hide-or-reload'};await tick();
  focused=false;await tick();focused=true;await tick();
  assert.equal(await seconds(),0,'never bridge stale routes, interrupted visibility or window changes');
  assert.equal((await saved()).readingStatus??'unread','unread');
  assert.equal((await saved()).lastReadAt,undefined);
  await tick(29000);
  assert.equal((await saved()).lastReadAt,now);
  assert.equal((await saved()).readingStatus??'unread','unread');
  await tick(2000);await tick(29000);
  assert.equal(await seconds(),60);
  assert.equal((await saved()).readingStatus,'reading');
  assert.equal((await saved()).readSeconds,30,'stop collecting per-record evidence at the threshold');
  assert.equal((await saved()).lastReadAt,now,'reading still advances after promotion');
  const last=now;
  reply=null;await tick();await tick();
  assert.equal((await saved()).lastReadAt,last);
  assert.equal(await seconds(),60,'a failed or closed reader stops contributing');
});

test('a global PDF stream is read-only until saved, then bound to the current record and live tab',async t=>{
  const f=fixture(t);await initializeAccountLibraries(f.raw);
  const url='https://docs.test/book.pdf',tab={id:7,url:url+'#page=9',status:'complete'};
  f.browser.tabs.get=async()=>tab;
  f.browser.mimeHandler={getMimeHandlerOptions:async()=>({enabled:true})};
  const a=await f.open();t.after(()=>a.dispose());
  const reader={id:'test',url:f.browser.runtime.getURL('src/reader/reader.html'),frameId:3,tab};
  const request=(type,fields={})=>f.send(a,type,{sourceUrl:url,...fields},reader);
  const books=async()=>(await createRecordStore(await f.openLibrary(f.raw)).list()).books;
  assert.deepEqual(await request('reader-state'),{ok:true,tracked:false});
  assert.equal((await books()).length,0);
  const {book}=await f.send(a,'enroll-link',{url});
  const bound=await request('reader-state');
  assert.equal(bound.recordId,book.id);
  assert.equal(bound.downloadUrl,undefined);
  await f.send(a,'open-record',{bookId:book.id});
  assert.equal(f.opened.at(-1).url,url);
  const progress={recordId:book.id,createdAt:bound.createdAt,page:9,operationAt:Date.now()};
  assert.equal((await request('reader-progress',{...progress,recordId:'stale'})).tracked,false);
  assert.equal((await request('reader-progress',progress)).tracked,true);
  assert.equal((await books())[0].progress.page,9);
  tab.pendingUrl='https://docs.test/next.pdf';
  assert.equal((await request('reader-progress',{...progress,page:12,operationAt:Date.now()+2})).ok,false);
  assert.equal((await books())[0].progress.page,9);
});

test('only the live cloud MIME tab can obtain a first grant and record in one reply',async t=>{
  const f=fixture(t);await initializeAccountLibraries(f.raw);
  const book={id:'pdf',tracked:true,type:'online',kind:'pdf',url:'https://docs.test/book.pdf',progress:{page:19}};
  const key=await libraryKey('A',{kind:'record',source:'online_pdf',url:book.url});
  const tab={id:7,url:cloudReaderUrl(key)},sourceUrl=tab.url+'#page=9';
  const reader={id:'test',url:f.browser.runtime.getURL('src/reader/reader.html'),frameId:3,tab};
  f.browser.tabs.get=async()=>tab;
  const request=(fields={},sender=reader)=>new Promise(resolve=>{
    const pending=f.browser.runtime.onMessage.emit({namespace:'weblibrary',type:'reader-open',sourceUrl,...fields},sender,resolve);
    if(!pending.includes(true))resolve({ok:false});
  });
  const deny=async(...args)=>{
    const result=await request(...args);
    assert.equal(result.ok,false);
    assert.equal(result.grant,undefined);
    assert.equal(result.downloadUrl,undefined);
  };
  const guest=await f.open();
  await deny();
  guest.dispose();
  await f.login('A','a1');
  const a=await f.open();t.after(()=>a.dispose());
  await a.services.records.replace([book]);
  await a.services.storage.set({[LIBRARY_KEY]:{known:{[key]:{bookId:book.id}}}});
  const url='https://swordlab.dev/api/orna/v1/pdf/'+key+'/content?ticket=a.b.c';
  const source={url,key,scope:await a.services.pdfStorage.sessionScope()};
  let calls=0;
  // Cover recovery can race this test. Keep it separate from Reader
  // grants, including the account and navigation changes below.
  let openReader=async()=>{calls++;return source;};
  a.services.pdfStorage.open=async(_book,options)=>options?.forCover?null:openReader();
  await deny({accessId:'stale'});
  await deny({type:'reader-state'});
  await deny({sourceUrl:book.url},{...reader,tab:{...tab,url:book.url}});
  await deny({},{...reader,url:f.browser.runtime.getURL('src/library.html')});
  await deny({},{...reader,tab:{...tab,url:book.url}});
  assert.equal(calls,0);
  const result=await request();
  assert.deepEqual(result.grant,{allowed:true,signedIn:true,accessId:a.accessId});
  assert.equal(result.recordId,book.id);
  assert.equal(result.page,19);
  assert.equal(result.downloadUrl,url);
  assert.equal(calls,1);
  openReader=async()=>{
    f.browser.tabs.get=async()=>({...tab,pendingUrl:book.url});
    return source;
  };
  await deny();
  f.browser.tabs.get=async()=>tab;
  const credential=f.data[ACCOUNT_KEY];
  openReader=async()=>{
    await f.raw.set({[ACCOUNT_KEY]:{...credential,onlineLeaseBlocked:true}});
    return source;
  };
  await deny();
  await f.raw.set({[ACCOUNT_KEY]:credential});
  openReader=async()=>{await f.login('A','a2');return source;};
  await deny();
});

test('reader-open preflights the tab during a shelf pull but grants the settled page and reuses its signature',async t=>{
  const {CLOUD_KEY,recordKey}=await import('../src/cloud-progress.mjs');
  const f=fixture(t);await initializeAccountLibraries(f.raw);await f.login('A','a1');
  const a=await f.open();t.after(()=>a.dispose());
  const {records,storage,pdfStorage,cloudProgress}=a.services;
  const book={id:'pdf',tracked:true,type:'online',kind:'pdf',url:'https://docs.test/book.pdf',progress:{page:3}};
  const key=await libraryKey('A',{kind:'record',source:'online_pdf',url:book.url});
  const scope=await pdfStorage.sessionScope(),knownKey=await recordKey('A',book);
  await records.replace([book]);
  await storage.set({
    [CLOUD_KEY]:{userId:'A',mode:'orna_cloud',settingsScope:scope,known:{[knownKey]:{page:19}}},
    [PDF_STORAGE_KEY]:{userId:'A',scope,enabled:true,preference:'cloud',records:{}}
  });
  const created=Promise.withResolvers(),release=Promise.withResolvers();
  let signatures=0,tabReads=0,settled=false;
  assert.equal(await pdfStorage.preferredKey(book),key);
  pdfStorage.open=async(_,options)=>{
    if(options?.forCover)return null;
    signatures++;
    return {key,scope,url:'https://swordlab.dev/api/orna/v1/pdf/'+key+'/content?ticket=a.b.c'};
  };
  cloudProgress.sync=async({onCatalogReady})=>{
    onCatalogReady();
    await release.promise;
    await records.replace([{...book,progress:{page:19}}]);
    settled=true;
    return {state:'enabled'};
  };
  f.browser.tabs.create=async({url})=>{const tab={id:7,url};created.resolve(tab);return tab;};
  const opening=f.send(a,'open-record',{bookId:book.id});
  const tab=await Promise.race([created.promise,opening.then(()=>null)]);
  assert.equal(tab?.url,cloudReaderUrl(key));
  f.browser.tabs.get=async()=>{tabReads++;return tab;};
  const reader={id:'test',url:f.browser.runtime.getURL('src/reader/reader.html'),frameId:3,tab};
  const reply=f.send(a,'reader-open',{sourceUrl:tab.url,accessId:undefined},reader).then(result=>{
    assert.equal(settled,true,'no grant before the new page is persisted');
    return result;
  });
  await new Promise(resolve=>setImmediate(resolve));
  assert.ok(tabReads>0,'the tab check must not queue behind the pull');
  release.resolve();
  assert.equal((await opening).ok,true);
  const result=await reply;
  assert.equal(result.grant?.accessId,a.accessId);
  assert.equal(result.page,19);
  assert.equal(signatures,1);
});

test('removing a book or ending a session discards its cached PDF',async t=>{
  const {readCachedPdf}=await import('../src/reader/pdf-cache.mjs');
  globalThis.indexedDB=new IDBFactory();
  t.after(()=>{delete globalThis.indexedDB;});
  const f=fixture(t,openApplicationLibrary);await initializeAccountLibraries(f.raw);await f.login('A','a1');
  const a=await f.open();t.after(()=>a.dispose());
  const {book}=await f.send(a,'enroll-link',{url:'https://docs.test/book.pdf'});
  const {book:other}=await f.send(a,'enroll-link',{url:'https://docs.test/other.pdf'});
  const read=b=>readCachedPdf({accessId:a.accessId,record:{recordId:b.id,createdAt:b.firstOpenedAt,tracked:true},
    stream:{source:b.url,etag:'"one"'},current:async()=>true,download:async()=>new Uint8Array([1])});
  for(const b of [book,other])await (await read(b)).save();
  assert.ok((await read(book)).hit);
  assert.ok((await f.send(a,'remove-book',{bookId:book.id})).ok);
  assert.ok(!(await read(book)).hit);
  assert.ok((await read(other)).hit);
  await f.client.signOut();
  assert.ok(!(await read(other)).hit);
});

test('startup cover recovery limits outstanding record probes and stops when the owner closes',async t=>{
  const f=fixture(t);await initializeAccountLibraries(f.raw);
  const lease=await f.openLibrary(f.raw);
  const books=Array.from({length:50},(_,i)=>({id:String(i),tracked:true,kind:'web',shelfId:'reading',url:'https://example.test/'+i}));
  await createRecordStore(lease).replace(books);
  let release,started,reads=0;
  const gate=new Promise(resolve=>release=resolve),first=new Promise(resolve=>started=resolve);
  const openLibrary=async()=>({...lease,async get(keys){
    if([keys].flat().some(k=>k.startsWith('book:'))){reads++;started();await gate;}
    return lease.get(keys);
  }});
  const controller=await createScopedLibraryController(f.browser,f.client,{openLibrary,cache:f.cache});
  try{
    await first;
    await new Promise(resolve=>setImmediate(resolve));
    assert.ok(reads<=4,'unbounded probes: '+reads);
  }finally{controller.dispose();release();}
});
