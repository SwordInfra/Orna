import test from 'node:test';
import assert from 'node:assert/strict';
import {recordKey,createCloudProgress,CLOUD_KEY} from '../src/cloud-progress.mjs';
import {ACCOUNT_KEY} from '../src/account-client.mjs';
const token='a'.repeat(43), url='https://example.test/private.pdf?q=secret';
const book=(page=12)=>({id:'local',kind:'pdf',type:'online',tracked:true,url,progress:{version:2,page,updatedAt:100}});
function setup(){
  const data={books:[book()], [ACCOUNT_KEY]:{token,expiresAt:Date.now()+1e6}};
  let user='a', remote=null, fail=false;
  const calls=[];
  const storage={get:async keys=>Object.fromEntries((Array.isArray(keys)?keys:[keys]).map(k=>[k,structuredClone(data[k])])),set:async values=>Object.assign(data,structuredClone(values)),remove:async k=>delete data[k]};
  const fetcher=async(path,opts)=>{
    calls.push([path,opts.body?JSON.parse(opts.body):null]);
    if(fail)throw Error('offline');
    if(path.endsWith('/me'))return Response.json({user:{id:user}});
    const body=JSON.parse(opts.body);
    if(path.endsWith('/pull'))return Response.json({records:remote?[remote]:[]});
    const change=body.changes[0];
    if(change.base_revision!==(remote?.revision||0))return Response.json({results:[{key:change.key,status:'conflict',record:remote}]});
    remote={key:change.key,page:change.page,revision:change.base_revision+1,device_id:change.device_id,mutation_id:change.mutation_id,updated_at:101};
    return Response.json({results:[{key:change.key,status:'applied',record:remote}]});
  };
  return {data,calls,client:createCloudProgress({storage:{local:storage}},fetcher),setUser:v=>user=v,setRemote:v=>remote=v,getRemote:()=>remote,setFail:v=>fail=v};
}
test('account-scoped deterministic keys; exclude local files and untracked records',async()=>{
  assert.equal(await recordKey('a',book()),await recordKey('a',{...book(),id:'another',url:url+'#page=7'}));
  assert.notEqual(await recordKey('a',book()),await recordKey('b',book()));
  assert.equal(await recordKey('a',{...book(),url:'file:///private.pdf',type:'local'}),null);
  assert.equal(await recordKey('a',{...book(),tracked:false}),null);
});
test('opt-in, only opaque progress, remote wins conflicts, backward page, offline retry and account switch',async()=>{
  const s=setup();
  assert.equal((await s.client.sync()).state,'disabled');assert.equal(s.calls.length,0);
  await s.client.enable();await s.client.sync();
  assert.equal(s.getRemote().page,12);
  assert.ok(!JSON.stringify(s.calls).includes('example.test'));
  const pushes=()=>s.calls.filter(([p])=>p.endsWith('/push')).length;
  await s.client.sync();assert.equal(pushes(),1);
  s.data.books=[{...book(5),progress:{version:2,page:5,updatedAt:200}}];
  await s.client.sync();assert.equal(s.getRemote().page,5);
  s.setRemote({...s.getRemote(),page:99,revision:3});
  s.data.books=[book(8)];await s.client.sync();
  assert.equal(s.data.books[0].progress.page,99);assert.equal(s.data.books[0].nativeProgressRestore,'pending');
  s.data.books=[book(15)];s.setFail(true);await assert.rejects(s.client.sync());assert.equal(s.data.books[0].progress.page,15);
  s.setFail(false);await s.client.sync();assert.equal(s.getRemote().page,15);
  s.setUser('b');assert.equal((await s.client.sync()).state,'account-changed');
  assert.equal(s.getRemote().page,15);
  await s.client.disable();assert.equal(s.data[CLOUD_KEY],undefined);assert.equal(s.data.books[0].progress.page,15);
});
