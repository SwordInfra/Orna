import test from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory} from 'fake-indexeddb';
import {createAnnotationStore} from '../src/annotation-store.mjs';
import {createPdfAnnotations} from '../src/pdf-annotations.mjs';
import {libraryKey,LIBRARY_KEY} from '../src/cloud-library.mjs';
import {ACCOUNT_KEY} from '../src/account-client.mjs';
import {CLOUD_KEY} from '../src/reading-reset.mjs';
import {createRecordStore} from '../src/record-store.mjs';
import {fixtureStorage} from './record-storage-fixture.mjs';

const fingerprint='a'.repeat(64);
const mark=(color=0)=>({id:crypto.randomUUID(),color,rects:[[2,10,20,40,60]]});
async function setup(t){
  const factory=new IDBFactory(),store=createAnnotationStore('account:demo',{factory});
  const id=crypto.randomUUID(),book={id,tracked:true,type:'local',kind:'pdf',url:'file:///a.pdf',firstOpenedAt:42};
  const payload={kind:'record',source:'local_pdf',local_id:id,created_at:42};
  const key=await libraryKey('demo',payload);
  const catalog={userId:'demo',mode:'orna_cloud',known:{}};
  const data={books:[book],[ACCOUNT_KEY]:{user:{id:'demo'},token:'x'.repeat(43),scope:'a',expiresAt:Date.now()+60000},
    [CLOUD_KEY]:{userId:'demo',mode:'orna_cloud',settingsScope:'a',localEnabled:false,readingReset:{version:5}},[LIBRARY_KEY]:catalog};
  const storage=fixtureStorage(data),calls=[],events=[];
  const remote={version:0,items:[],fingerprint:null};
  const controls={};
  const api=createPdfAnnotations({store,storage,notify:(...args)=>events.push(args),authorizedFetch:async(url,options)=>{
    const body=options.body&&JSON.parse(options.body);
    calls.push({url,method:options.method,headers:options.headers,body});
    await controls.beforeReply?.();
    if(controls.offline)throw Error('offline');
    if(body){
      if(body.version!==remote.version)return Response.json({...remote,error:'annotations_conflict'},{status:409});
      Object.assign(remote,body,{version:body.version+1});
    }
    return Response.json(remote);
  }});
  t.after(()=>api.dispose());
  const handle=(action,fields)=>api.handle(book,{action,fingerprint,...fields});
  return {book,id,data,catalog,storage,key,store,factory,api,remote,calls,events,controls,
    synced:()=>{catalog.known[key]={payload};},open:()=>handle('open'),put:item=>handle('put',{item}),remove:id=>handle('remove',{id})};
}

test('unsynced highlights persist by account and never enroll the book; metadata acknowledgement alone enables upload',async t=>{
  const f=await setup(t),a=mark();
  assert.deepEqual((await f.open()).items,[]);
  assert.equal((await f.put(a)).ok,true);
  await f.api.flush();
  assert.equal(f.calls.length,0);
  assert.deepEqual((await f.open()).items,[a]);
  assert.equal(await createAnnotationStore('account:other',{factory:f.factory}).get(f.id),undefined);
  f.synced();
  await f.api.flush();
  assert.deepEqual(f.remote.items,[a]);
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0].url,'https://swordlab.dev/api/orna/v1/annotations/'+f.key);
  assert.equal(f.calls[0].headers['X-Orna-Record-Created-At'],'42');
  assert.equal(f.calls[0].headers['X-Orna-Reset-Version'],'5');
  assert.deepEqual(f.calls[0].body,{items:[a],fingerprint,version:0});
  await f.api.flush();
  assert.equal(f.calls.length,1);
});
test('no requests for deleted, stale, reset, wrong account, disabled or consent-pending records',async t=>{
  const f=await setup(t);f.synced();await f.put(mark());
  const cfg=f.data[CLOUD_KEY];
  for(const [object,key,value] of [[f.catalog,'deletes',{[f.key]:{}}],[f.catalog,'quotaRejected',{[f.key]:true}],
    [f.catalog,'consentRequired',true],[cfg,'userId','other'],[cfg,'mode','off'],[cfg,'settingsScope','expired'],
    [cfg.readingReset,'clearing',true],[f.catalog.known[f.key].payload,'created_at',12],[f.book,'tracked',false]]){
    const old=object[key];object[key]=value;await f.api.flush();object[key]=old;
    assert.equal(f.calls.length,0,key);
  }
});
test('local changes survive offline and CAS rebase keeps remote additions and deletions',async t=>{
  const f=await setup(t),[a,b,c,d,e]=Array.from({length:5},()=>mark());
  f.synced();for(const item of [a,b,c])await f.put(item);await f.api.flush();
  f.controls.offline=true;
  await f.remove(a.id);await f.put({...b,color:2});await f.put({...c,color:1});await f.put(d);
  await f.api.flush();
  f.controls.offline=false;Object.assign(f.remote,{version:2,items:[a,b,e]});
  await f.api.flush();
  assert.deepEqual(f.remote.items,[{...b,color:2},e,d]);
  assert.deepEqual((await f.store.get(f.id)).items,f.remote.items);
  assert.equal(f.remote.version,3);
});
test('changes during a PUT are not acknowledged by the older response',async t=>{
  const f=await setup(t),a=mark();f.synced();await f.put(a);
  f.controls.beforeReply=async()=>{delete f.controls.beforeReply;await f.remove(a.id);};
  await f.api.flush();await f.api.flush();
  assert.deepEqual(f.remote.items,[]);
  assert.equal(f.remote.version,2);
});
test('local cap, shape validation, no text or arbitrary fields, and cleanup with record removal',async t=>{
  const f=await setup(t),a=mark();
  for(const invalid of [{...a,text:'private'},{...a,rects:[[1,1,1,0,2]]},{...a,color:4},{...a,id:'bad'}]){
    assert.equal((await f.put(invalid)).ok,false);
  }
  const big=()=>({...mark(),rects:Array.from({length:512},()=>[1234,123456,123456,123459,123459])});
  assert.equal((await f.put(big())).ok,true);
  assert.equal((await f.put(big())).error,'limit');
  await f.store.remove([f.id]);
  for(let i=0;i<100;i++)assert.equal((await f.put(mark())).ok,true);
  assert.equal((await f.put(mark())).error,'limit');
  f.storage.removeAnnotations=ids=>f.store.remove(ids);
  await createRecordStore(f.storage).replace([],{},[f.book]);
  assert.equal(await f.store.get(f.id),undefined);
});

async function until(isReady){
  const deadline=Date.now()+5000;
  while(!await isReady()){
    if(Date.now()>deadline)assert.fail('Timed out waiting for background annotation sync');
    await new Promise(resolve=>setTimeout(resolve,10));
  }
}
test('opens from the local cache, then fetches just this online record and preserves edits during the GET',async t=>{
  const f=await setup(t),a=mark(),b=mark(2),c=mark(3);
  const url='https://example.org/reader.pdf';
  Object.assign(f.book,{type:'online',url});
  const payload={kind:'record',source:'online_pdf',url,created_at:42};
  const key=await libraryKey('demo',payload);
  f.catalog.known[key]={payload};
  Object.assign(f.remote,{version:3,items:[a,b],fingerprint});
  await f.store.put(f.id,{version:2,items:[a],fingerprint,createdAt:42});
  const gate=Promise.withResolvers();
  f.controls.beforeReply=()=>gate.promise;
  assert.deepEqual((await f.open()).items,[a]);
  await until(()=>f.calls.length);
  assert.equal(f.calls[0].method,'GET');
  assert.equal(f.calls[0].url,'https://swordlab.dev/api/orna/v1/annotations/'+key);
  await f.put(c);
  gate.resolve();
  await until(async()=>(await f.store.get(f.id)).version===3);
  assert.deepEqual((await f.store.get(f.id)).items,[a,b,c]);
  await f.api.flush();
  assert.deepEqual(f.remote.items,[a,b,c]);
  assert.equal(f.remote.version,4);
});

test('the same URL with a different document fingerprint never overlays or overwrites an earlier PDF',async t=>{
  const f=await setup(t);
  f.synced();Object.assign(f.remote,{version:1,fingerprint:'b'.repeat(64),items:[mark()]});
  assert.deepEqual((await f.open()).items,[]);
  await until(()=>f.events.length);
  assert.equal(f.events[0][2],'conflict');
  assert.equal(await f.store.get(f.id),undefined);
  assert.deepEqual(f.calls.map(r=>r.method),['GET']);
});

test('a delayed response cannot repopulate a deleted book or a different generation',async t=>{
  const f=await setup(t);
  f.synced();await f.put(mark());
  f.controls.beforeReply=async()=>{
    await f.store.remove([f.id]);
    f.book.firstOpenedAt=51;
    f.catalog.known[f.key].payload.created_at=51;
  };
  await f.api.flush();
  assert.equal(await f.store.get(f.id),undefined);
});

test('a conflict beyond the item cap keeps the local edits pending and leaves the server intact',async t=>{
  const f=await setup(t),a=mark();
  f.synced();Object.assign(f.remote,{version:1,fingerprint,items:Array.from({length:100},()=>mark())});
  await f.put(a);await f.api.flush();
  assert.deepEqual((await f.store.get(f.id)).items,[a]);
  assert.deepEqual(await f.store.dirty(),[f.id]);
  assert.equal(f.events.at(-1)[2],'limit');
  assert.equal(f.remote.items.length,100);
  assert.equal(f.calls.length,1);
});
