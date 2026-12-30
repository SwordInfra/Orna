import test from 'node:test';
import assert from 'node:assert/strict';
import {createCloudStatus,CLOUD_STATUS_KEY} from '../src/cloud-status.mjs';
import {ACCOUNT_KEY} from '../src/account-client.mjs';

function setup(){
  const data={[ACCOUNT_KEY]:{token:'a'.repeat(43),expiresAt:Date.now()+60000}};
  const local={get:async key=>Object.fromEntries((Array.isArray(key)?key:[key]).map(k=>[k,structuredClone(data[k])])),set:async patch=>Object.assign(data,structuredClone(patch))};
  let result={state:'enabled',mode:'orna_cloud',lastSyncAt:null}, failure=null, offline=false, hook;
  let calls=0;
  const client={status:async()=>result,attach:async()=>result,sync:async()=>{calls++;await hook?.();if(failure)throw failure;return result;}};
  const create=()=>createCloudStatus({storage:{local}},client,{isOffline:()=>offline});
  return {data,monitor:create(),create,result:v=>result=v,fail:v=>failure=v,offline:v=>offline=v,hook:v=>hook=v,calls:()=>calls};
}
test('never synced, successful batch, failure persists across worker restart and retry recovers',async()=>{
  const s=setup();
  assert.equal((await s.monitor.status()).syncState,'never');
  s.result({state:'enabled',mode:'orna_cloud',lastSyncAt:100});
  await s.monitor.sync();
  assert.deepEqual(await s.monitor.snapshot(),{state:'enabled',mode:'orna_cloud',lastSyncAt:100,syncState:'success'});
  s.fail(Error('secret URL or token'));s.offline(true);
  await assert.rejects(s.monitor.sync());
  const restarted=s.create();
  assert.deepEqual(await restarted.status(),{state:'enabled',mode:'orna_cloud',lastSyncAt:100,syncState:'offline'});
  assert.ok(!JSON.stringify(s.data[CLOUD_STATUS_KEY]).includes('secret'));
  s.fail(null);s.offline(false);s.result({state:'enabled',mode:'orna_cloud',lastSyncAt:200});
  await restarted.sync();
  assert.equal((await restarted.snapshot()).syncState,'success');
  assert.equal((await restarted.snapshot()).lastSyncAt,200);
});
test('syncing is observable and concurrent manual calls share a single batch',async()=>{
  const s=setup();await s.monitor.status();
  let release,started;
  const entered=new Promise(r=>started=r);
  s.hook(()=>{started();return new Promise(r=>release=r);});
  const first=s.monitor.sync(),second=s.monitor.sync();
  await entered;
  assert.equal((await s.monitor.snapshot()).syncState,'syncing');
  release();await Promise.all([first,second]);
  assert.equal(s.calls(),1);
});
test('signed out or switched credentials never expose cached status of another account',async()=>{
  const s=setup();s.result({state:'enabled',mode:'orna_cloud',lastSyncAt:100});await s.monitor.sync();
  s.data[ACCOUNT_KEY]={token:'b'.repeat(43),expiresAt:Date.now()+60000};
  assert.equal((await s.monitor.snapshot()).lastSyncAt,null);
  s.data[ACCOUNT_KEY].expiresAt=0;
  assert.equal((await s.monitor.snapshot()).state,'unavailable');
  delete s.data[ACCOUNT_KEY];
  assert.equal((await s.monitor.snapshot()).state,'signed-out');
});
test('disabled mode resets success; a partial batch is not a global up-to-date claim',async()=>{
  const s=setup();s.result({state:'enabled',mode:'orna_cloud',lastSyncAt:100});await s.monitor.sync();
  s.result({state:'disabled',mode:'off',lastSyncAt:null});
  assert.deepEqual(await s.monitor.status(),{state:'disabled',mode:'off',lastSyncAt:null,syncState:'idle'});
});
test('empty targeted or periodic batch does not hide a previous failure',async()=>{
  const s=setup();s.result({state:'enabled',mode:'orna_cloud',lastSyncAt:100,batchSize:1});
  await s.monitor.sync();
  s.fail(Error('network'));await assert.rejects(s.monitor.sync());
  s.fail(null);s.result({state:'enabled',mode:'orna_cloud',lastSyncAt:100,batchSize:0});
  assert.equal((await s.monitor.sync()).syncState,'error');
  s.result({state:'enabled',mode:'orna_cloud',lastSyncAt:100,batchSize:1});
  assert.equal((await s.monitor.sync()).syncState,'success');
});

test('a settings refresh cannot hide a failed progress sync after a successful catalog sync',async()=>{
  const s=setup();
  s.result({state:'enabled',mode:'orna_cloud',lastSyncAt:100,batchSize:1});
  await s.monitor.sync();
  s.fail(Error('progress failed'));await assert.rejects(s.monitor.sync());
  s.result({state:'enabled',mode:'orna_cloud',lastSyncAt:200,consentRequired:false});
  assert.equal((await s.monitor.status()).syncState,'error');
  s.fail(null);await s.monitor.sync();
  assert.equal((await s.monitor.snapshot()).syncState,'success');
});

test('expiry and access-token rotation retain the same device sync status',async()=>{
  const s=setup();s.data[ACCOUNT_KEY].scope='device:stable';
  s.result({state:'enabled',mode:'orna_cloud',lastSyncAt:100});await s.monitor.sync();
  s.data[ACCOUNT_KEY].expiresAt=0;
  assert.equal((await s.monitor.snapshot()).lastSyncAt,100);
  s.data[ACCOUNT_KEY].token='b'.repeat(43);
  assert.equal((await s.monitor.snapshot()).lastSyncAt,100);
});

test('record quota stays visible through settings refresh and targeted sync until a complete retry succeeds',async()=>{
  const s=setup();await s.monitor.status();
  s.result({state:'enabled',mode:'orna_cloud',lastSyncAt:100,batchSize:1});await s.monitor.sync();
  s.fail(Object.assign(Error('private context'),{code:'record_quota_exceeded'}));await assert.rejects(s.monitor.sync());
  assert.equal((await s.monitor.snapshot()).reason,'record_quota_exceeded');
  s.fail(null);s.result({state:'enabled',mode:'orna_cloud',lastSyncAt:200,batchSize:1});
  assert.equal((await s.monitor.status()).reason,'record_quota_exceeded');
  assert.equal((await s.monitor.sync({bookIds:['a']})).reason,'record_quota_exceeded');
  assert.equal((await s.monitor.sync()).reason,undefined);
  assert.ok(!JSON.stringify(s.data[CLOUD_STATUS_KEY]).includes('private context'));
});

test('opening one book persists the outcome without a transient full-sync write',async()=>{
  const s=setup();
  await s.monitor.status();
  const previous=s.data[CLOUD_STATUS_KEY];
  s.hook(()=>assert.equal(s.data[CLOUD_STATUS_KEY],previous));
  s.result({state:'enabled',mode:'orna_cloud',lastSyncAt:123,batchSize:1});
  await s.monitor.sync({pullOnly:true,bookIds:['one']});
  assert.equal((await s.monitor.snapshot()).lastSyncAt,123);
});

test('a repeated page pull still syncs but only persists a changed status in the same account',async()=>{
  const s=setup(),pull={pullOnly:true,bookIds:['one']};
  s.result({state:'enabled',mode:'orna_cloud',lastSyncAt:123,batchSize:1,consentRequired:false});
  await s.monitor.sync(pull);
  const saved=s.data[CLOUD_STATUS_KEY];
  assert.equal((await s.monitor.sync(pull)).syncState,'success');
  assert.equal(s.calls(),2);
  assert.equal(s.data[CLOUD_STATUS_KEY],saved);
  s.result({state:'enabled',mode:'orna_cloud',lastSyncAt:123,batchSize:1,consentRequired:true});
  await s.monitor.sync(pull);
  assert.equal(s.data[CLOUD_STATUS_KEY].consentRequired,true);
  s.hook(()=>{s.data[ACCOUNT_KEY].token='b'.repeat(43);});
  assert.equal((await s.monitor.sync(pull)).state,'unavailable');
});
