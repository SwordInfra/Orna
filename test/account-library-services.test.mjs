import test from 'node:test';
import assert from 'node:assert/strict';
import {ACCOUNT_KEY,ACCOUNT_EPOCH_KEY,createAccountClient} from '../src/account-client.mjs';
import {initializeAccountLibraries,openAccountLibrary,libraryStorageKey} from '../src/account-library-storage.mjs';
import {createAccountLibraryServices} from '../src/account-library-services.mjs';
import {CLOUD_KEY} from '../src/cloud-progress.mjs';
import {LIBRARY_KEY} from '../src/cloud-library.mjs';
import {PDF_STORAGE_KEY} from '../src/cloud-pdf-storage.mjs';

function fixture(){
  const data={},sessionData={},listeners=new Set(),covers=new Map(),calls=[];
  const raw={
    get:async keys=>structuredClone(keys===null?data:Object.fromEntries((Array.isArray(keys)?keys:[keys]).filter(k=>Object.hasOwn(data,k)).map(k=>[k,data[k]]))),
    set:async patch=>{
      const changes={};for(const [key,value] of Object.entries(patch)){changes[key]={oldValue:data[key],newValue:value};data[key]=structuredClone(value);}
      for(const fn of [...listeners])fn(changes,'local');
    },
    remove:async keys=>{const changes={};for(const key of Array.isArray(keys)?keys:[keys]){changes[key]={oldValue:data[key]};delete data[key];}for(const fn of [...listeners])fn(changes,'local');}
  };
  const browser={runtime:{id:'fixture'},storage:{local:raw,session:{get:async keys=>structuredClone(Object.fromEntries((Array.isArray(keys)?keys:[keys]).filter(k=>Object.hasOwn(sessionData,k)).map(k=>[k,sessionData[k]]))),set:async patch=>Object.assign(sessionData,structuredClone(patch)),remove:async keys=>{for(const key of Array.isArray(keys)?keys:[keys])delete sessionData[key];}},onChanged:{addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn)}}};
  const account=id=>({user:{id,name:id,email:id+'@test.invalid'},token:(id==='A'?'a':'b').repeat(43),refreshToken:'r'.repeat(43),scope:'device:'+id,expiresAt:Date.now()+3600000});
  const login=(id,epoch)=>raw.set({[ACCOUNT_KEY]:account(id),[ACCOUNT_EPOCH_KEY]:epoch});
  const cache={getCoverBlob:async key=>covers.get(key),putCover:async(key,value)=>covers.set(key,value),removeCover:async key=>covers.delete(key)};
  let network=async(url,opts)=>{calls.push([url,opts.headers?.Authorization]);if(url.endsWith('/settings'))return Response.json({user_id:opts.headers.Authorization.endsWith('a'.repeat(43))?'A':'B',sync_mode:'off',updated_at:1});throw Error('unexpected request '+url);};
  const fetcher=(...args)=>network(...args);
  const client=createAccountClient(browser,fetcher);
  const open=()=>createAccountLibraryServices(browser,client,{fetcher,cache,openLibrary:openAccountLibrary});
  return {raw,data,login,browser,client,open,covers,calls,network:fn=>network=fn};
}
const book=(title)=>({id:'same',title,url:'https://example.test/same.pdf',kind:'pdf',type:'online',tracked:true,shelfId:'reading',progress:{page:5,updatedAt:1}});
test('indexed lookup and enrollment forward only through a live account lease',async()=>{
  for(const method of ['findTracked','enroll']){
    const f=fixture();await initializeAccountLibraries(f.raw);await f.login('A','a1');
    const plain=await f.open();
    assert.equal(plain.storage[method],undefined);
    plain.dispose();
    const lease=await openAccountLibrary(f.raw);
    const args=['https://example.test/doc.pdf',()=>book('new')];
    let called=0;
    lease[method]=async(...received)=>{
      assert.deepEqual(received,args);
      if(++called===2)await f.login('B','b1');
      return 123;
    };
    const service=await createAccountLibraryServices(f.browser,f.client,{openLibrary:async()=>lease});
    try{
      assert.equal(await service.storage[method](...args),123);
      await assert.rejects(service.storage[method](...args),/scope/i);
      await assert.rejects(service.storage[method](...args),/scope/i);
      assert.equal(called,2);
    }finally{service.dispose();}
  }
});
test('real cloud, record and cover services are bound to account libraries; offline logout never reveals them to guest or B',async()=>{
  const f=fixture();await initializeAccountLibraries(f.raw);await f.login('A','a1');
  const a=await f.open();
  await a.records.replace([book('A only')],{shelves:[{id:'reading',name:'A category'}]});
  await a.cache.putCover('same',new Blob(['A cover']));
  assert.equal((await a.cloudProgress.status()).state,'disabled');
  assert.equal((await a.storage.get(CLOUD_KEY))[CLOUD_KEY].userId,'A');
  await a.storage.set({[LIBRARY_KEY]:{userId:'A',pending:{change:1}},[PDF_STORAGE_KEY]:{scope:'device:A',userId:'A',records:{same:{title:'A only',status:'stored'}}}});
  assert.equal((await a.pdfStorage.snapshot()).records.same.title,'A only');
  await f.raw.set({[ACCOUNT_KEY]:{...f.data[ACCOUNT_KEY],expiresAt:0}});
  assert.equal((await a.records.get('same')).title,'A only');
  f.network(async()=>{throw Error('offline');});
  await f.client.signOut();
  await assert.rejects(a.records.list(),/scope/i);
  await assert.rejects(a.cache.getCoverBlob('same'),/scope/i);
  const guest=await f.open();
  assert.deepEqual((await guest.records.list()).books,[]);
  assert.equal(await guest.cache.getCoverBlob('same'),undefined);
  assert.equal((await guest.cloudProgress.status()).state,'signed-out');
  assert.deepEqual((await guest.pdfStorage.snapshot()).records,{});
  await guest.records.replace([book('Guest')]);
  await f.login('B','b1');const b=await f.open();
  assert.deepEqual((await b.records.list()).books,[]);
  await b.records.replace([book('B only')]);await b.cache.putCover('same',new Blob(['B cover']));
  assert.equal(await (await b.cache.getCoverBlob('same')).text(),'B cover');
  await f.login('A','a2');const again=await f.open();
  assert.equal((await again.records.get('same')).title,'A only');
  assert.equal(await (await again.cache.getCoverBlob('same')).text(),'A cover');
  assert.equal((await again.storage.get(LIBRARY_KEY))[LIBRARY_KEY].pending.change,1);
  assert.equal(f.data[libraryStorageKey('guest','book:same')].title,'Guest');
  await assert.rejects(a.cache.putCover('same',new Blob(['late'])),/scope/i);
  assert.equal(await (await again.cache.getCoverBlob('same')).text(),'A cover');
  for(const service of [a,guest,b,again])service.dispose();
});

test('in-flight settings response cannot write to a new account; guarded requests are cancelled on epoch change',async()=>{
  const f=fixture();await initializeAccountLibraries(f.raw);await f.login('A','a1');
  let started,release,signal;const entered=new Promise(r=>started=r),gate=new Promise(r=>release=r);
  f.network(async(url,options)=>{signal=options.signal;started();await gate;return Response.json({user_id:'A',sync_mode:'off',updated_at:1});});
  const a=await f.open();const pending=a.cloudProgress.status();const rejected=assert.rejects(pending,/scope|abort/i);
  await entered;await f.login('B','b1');const b=await f.open();release();await rejected;
  assert.equal(signal.aborted,true);
  assert.equal((await b.storage.get(CLOUD_KEY))[CLOUD_KEY],undefined);
  assert.equal((await b.storage.get(LIBRARY_KEY))[LIBRARY_KEY],undefined);
  a.dispose();b.dispose();
});

test('scope-bound storage permits credential reads but never writes credentials, accesses a foreign namespace or returns a raw dump',async()=>{
  const f=fixture();await initializeAccountLibraries(f.raw);await f.login('A','a1');
  const a=await f.open();
  assert.equal((await a.storage.get(ACCOUNT_KEY))[ACCOUNT_KEY].user.id,'A');
  await assert.rejects(a.storage.set({[ACCOUNT_KEY]:null}),/key/i);
  await assert.rejects(a.storage.get(null),/key/i);
  await assert.rejects(a.storage.get(libraryStorageKey('account:B','book:same')),/key/i);
  a.dispose();
});

test('credential-only reads check the account and session in one snapshot even without notifications',async()=>{
  const f=fixture();await initializeAccountLibraries(f.raw);await f.login('A','a1');
  const service=await f.open();
  const read=f.raw.get,reads=[];
  f.raw.get=keys=>{reads.push(keys);return read(keys);};
  try{
    assert.deepEqual(await service.storage.get(ACCOUNT_KEY),{[ACCOUNT_KEY]:f.data[ACCOUNT_KEY]});
    assert.deepEqual(reads,[[ACCOUNT_KEY,ACCOUNT_EPOCH_KEY]]);
    f.data[ACCOUNT_EPOCH_KEY]='a2';
    await assert.rejects(service.storage.get(ACCOUNT_KEY),/scope/i);
    f.data[ACCOUNT_EPOCH_KEY]='a1';
    f.data[ACCOUNT_KEY].user.id='B';
    await assert.rejects(service.storage.get([ACCOUNT_KEY]),/scope/i);
  }finally{service.dispose();}
});

test('credential-only reads discard a valid snapshot if the lease is closed in flight',async()=>{
  const f=fixture();await initializeAccountLibraries(f.raw);await f.login('A','a1');
  const service=await f.open();
  const read=f.raw.get;
  f.raw.get=async keys=>{const snapshot=await read(keys);service.dispose();return snapshot;};
  await assert.rejects(service.storage.get(ACCOUNT_KEY),/scope/i);
});

test('mixed reads reject a session change after the scoped data was read',async t=>{
  const f=fixture();await initializeAccountLibraries(f.raw);await f.login('A','a1');
  const service=await f.open();t.after(()=>service.dispose());
  await service.storage.set({[CLOUD_KEY]:{userId:'A'}});
  const get=service.lease.get;
  service.lease.get=async keys=>{
    const data=await get(keys);
    f.data[ACCOUNT_EPOCH_KEY]='a2';
    return data;
  };
  await assert.rejects(service.storage.get([CLOUD_KEY,ACCOUNT_KEY]),/scope/i);
});

test('the only reader sample belongs to the active library epoch',async()=>{
  const f=fixture();await initializeAccountLibraries(f.raw);await f.login('A','a1');
  const a=await f.open(),sample={tabId:9,bookId:'same',time:42};
  await a.browser.storage.session.set({readingSample:sample});
  assert.deepEqual(await a.browser.storage.session.get('readingSample'),{readingSample:sample});
  await assert.rejects(a.browser.storage.session.set({unrelated:{}}),/session library key/i);
  await f.login('B','b1');
  const b=await f.open();
  assert.deepEqual(await b.browser.storage.session.get('readingSample'),{});
  await assert.rejects(a.browser.storage.session.get('readingSample'),/scope/i);
  await f.login('A','a2');
  const again=await f.open();
  assert.deepEqual(await again.browser.storage.session.get('readingSample'),{});
  a.dispose();b.dispose();again.dispose();
});

test('reading activity requests use the active account credential and cannot follow an account switch',async()=>{
  const {prepareReadingIncrement,readReadingActivity}=await import('../src/reading-activity.mjs');
  const {prepareReadingSyncIncrement}=await import('../src/cloud-reading-activity.mjs');
  const f=fixture();await initializeAccountLibraries(f.raw);await f.login('A','a1');
  const a=await f.open(),now=Date.now();let calls=0;
  f.network(async(url,opts)=>{
    assert.equal(url,'https://swordlab.dev/api/orna/v1/reading-activity/sync');
    assert.equal(opts.headers.Authorization,'Bearer '+'a'.repeat(43));
    const body=JSON.parse(opts.body);calls++;
    return Response.json({reset_version:0,summaries:body.mutation_id?[{period:'ALL',read_seconds:30,active_days:1}]:[],...(body.mutation_id?{ack:body.mutation_id}:{})});
  });
  await a.storage.set({...await prepareReadingIncrement(a.storage,now,30),...await prepareReadingSyncIncrement(a.storage,now,30)});
  await a.storage.set({[CLOUD_KEY]:{userId:'A',mode:'off'}});
  await a.cloudReadingActivity.sync({force:true});assert.equal(calls,2);
  assert.equal((await readReadingActivity(a.storage,'year',now)).totalSeconds,30);
  await f.login('B','b1');
  await assert.rejects(a.cloudReadingActivity.sync({force:true}),/scope/i);
  const b=await f.open();assert.equal((await readReadingActivity(b.storage,'year',now)).totalSeconds,0);
  f.network(async(url,opts)=>{assert.equal(opts.headers.Authorization,'Bearer '+'b'.repeat(43));calls++;return Response.json({reset_version:0,summaries:[]});});
  await b.cloudReadingActivity.sync({force:true});assert.equal(calls,3);
  await f.raw.remove(ACCOUNT_KEY);await f.raw.set({[ACCOUNT_EPOCH_KEY]:'guest'});
  const guest=await f.open();await guest.cloudReadingActivity.sync({force:true});assert.equal(calls,3);
  a.dispose();b.dispose();guest.dispose();
});
