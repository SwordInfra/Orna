import test from 'node:test';
import assert from 'node:assert/strict';
import {recordKey,createCloudProgress,CLOUD_KEY} from '../src/cloud-progress.mjs';
import {ACCOUNT_KEY} from '../src/account-client.mjs';
const token='a'.repeat(43), url='https://example.test/private.pdf?q=secret';
const book=(page=12)=>({id:'local',kind:'pdf',type:'online',tracked:true,url,progress:{version:2,page,updatedAt:100}});
function setup(){
  const data={books:[book()], [ACCOUNT_KEY]:{token,expiresAt:Date.now()+1e6}};
  let user='a', remote=null, fail=false, mode='off', denied=false, updatedAt=100, preference='source';
  const calls=[];
  const storage={get:async keys=>Object.fromEntries((Array.isArray(keys)?keys:[keys]).map(k=>[k,structuredClone(data[k])])),set:async values=>Object.assign(data,structuredClone(values)),remove:async k=>delete data[k]};
  const fetcher=async(path,opts)=>{
    calls.push([path,opts.body?JSON.parse(opts.body):null]);
    if(fail)throw Error('offline');
    if(path.endsWith('/settings'))return Response.json({user_id:user,sync_mode:mode,updated_at:updatedAt,online_pdf_preference:preference});
    if(path.endsWith('/me'))return Response.json({user:{id:user}});
    if(denied)return Response.json({error:'sync_mode_inactive'},{status:409});
    const body=JSON.parse(opts.body);
    if(path.endsWith('/pull'))return Response.json({records:remote?[remote]:[]});
    const change=body.changes[0];
    if(change.base_revision!==(remote?.revision||0))return Response.json({results:[{key:change.key,status:'conflict',record:remote}]});
    remote={key:change.key,page:change.page,revision:change.base_revision+1,device_id:change.device_id,mutation_id:change.mutation_id,updated_at:101};
    return Response.json({results:[{key:change.key,status:'applied',record:remote}]});
  };
  return {data,calls,client:createCloudProgress({storage:{local:storage}},fetcher),setUser:v=>user=v,setRemote:v=>remote=v,getRemote:()=>remote,setFail:v=>fail=v,setMode:v=>mode=v,setDenied:v=>denied=v,setPreference:v=>{preference=v;updatedAt++;}};
}
test('account-scoped deterministic keys; exclude local files and untracked records',async()=>{
  assert.equal(await recordKey('a',book()),await recordKey('a',{...book(),id:'another',url:url+'#page=7'}));
  assert.notEqual(await recordKey('a',book()),await recordKey('b',book()));
  assert.equal(await recordKey('a',{...book(),url:'file:///private.pdf',type:'local'}),null);
  assert.equal(await recordKey('a',{...book(),tracked:false}),null);
});
test('opt-in, only opaque progress, remote wins conflicts, backward page, offline retry and account switch',async()=>{
  const s=setup();
  assert.equal((await s.client.sync()).state,'disabled');assert.equal(s.calls.filter(([p])=>p.includes('/progress/')).length,0);
  s.setMode('orna_cloud');await s.client.sync();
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
  s.setMode('off');assert.equal((await s.client.sync()).state,'account-changed');
  assert.equal(s.data.books[0].progress.page,15);
});

test('server mode is authoritative; unsupported or unavailable mode never falls back to native',async()=>{
  const s=setup();
  s.setMode('orna_cloud');await s.client.sync();
  const count=()=>s.calls.filter(([p])=>p.includes('/progress/')).length;
  let before=count();
  s.data.books=[book(8)];s.setMode('off');
  assert.equal((await s.client.sync()).state,'disabled');assert.equal(count(),before);
  s.setMode('google_drive');assert.equal((await s.client.sync()).state,'unsupported');assert.equal(count(),before);
  s.setMode('evernote');assert.equal((await s.client.sync()).state,'unsupported');assert.equal(count(),before);
  s.setFail(true);await assert.rejects(s.client.sync());assert.equal(count(),before);
  s.setFail(false);s.setMode('orna_cloud');s.setDenied(true);
  assert.equal((await s.client.sync()).state,'mode-changed');
  assert.equal(s.data.books[0].progress.page,8);
  s.setDenied(false);await s.client.sync();
  assert.equal(s.data.books[0].progress.page,12);
});
test('new account requires explicit device attachment before uploading local records',async()=>{
  const s=setup();s.setMode('orna_cloud');await s.client.sync();
  s.setUser('b');s.setRemote(null);
  assert.equal((await s.client.sync()).state,'account-changed');assert.equal(s.getRemote(),null);
  await s.client.attach();await s.client.sync();assert.equal(s.getRemote().page,12);
});

test('targeted sync immediately pulls one selected PDF outside the rotating batch',async()=>{
  const s=setup();
  s.setMode('orna_cloud');
  const target={...book(),id:'target',url:'https://example.test/target.pdf'};
  delete target.progress;
  s.data.books=[...Array.from({length:50},(_,i)=>({...book(),id:'other'+i,url:'https://example.test/other'+i+'.pdf'})),target];
  const key=await recordKey('a',target);
  s.setRemote({key,page:86,revision:2});
  await s.client.sync({bookIds:['target']});
  assert.deepEqual(s.calls.find(([p])=>p.endsWith('/pull'))[1],{keys:[key]});
  assert.equal(s.data.books.at(-1).progress.page,86);
  assert.equal(s.data[CLOUD_KEY].cursor,0);
  const before=s.calls.length;
  await s.client.sync({bookIds:['missing']});
  assert.equal(s.calls.slice(before).filter(([p])=>p.includes('/progress/')).length,0);
});

test('full refresh reconciles all saved online PDFs including unopened records beyond the first batch',async()=>{
  const token='a'.repeat(43);
  const books=Array.from({length:47},(_,i)=>({...book(),id:'b'+i,url:'https://example.test/b'+i+'.pdf'}));
  const rows=new Map(await Promise.all(books.map(async b=>{const key=await recordKey('a',b);return [key,{key,page:86,revision:2}];})));
  const data={books,[ACCOUNT_KEY]:{token,expiresAt:Date.now()+1e6}};
  const local={get:async keys=>Object.fromEntries((Array.isArray(keys)?keys:[keys]).map(k=>[k,structuredClone(data[k])])),set:async patch=>Object.assign(data,structuredClone(patch))};
  let pulls=0;
  const client=createCloudProgress({storage:{local}},async(path,opts)=>{
    if(path.endsWith('/settings'))return Response.json({user_id:'a',sync_mode:'orna_cloud',updated_at:1});
    assert.ok(path.endsWith('/pull'),'stale native progress must not push');
    pulls++;
    const {keys}=JSON.parse(opts.body);
    assert.ok(keys.length<=20);
    return Response.json({records:keys.map(k=>rows.get(k))});
  });
  await client.sync({all:true});
  assert.equal(pulls,3);
  assert.ok(data.books.every(b=>b.progress.page===86&&b.nativeProgressRestore==='pending'));
});

test('disabling cloud releases the cloud restore guard so local native progress becomes authoritative',async()=>{
  const s=setup();
  s.setMode('orna_cloud');
  const key=await recordKey('a',s.data.books[0]);
  s.setRemote({key,page:86,revision:2});
  await s.client.sync();
  assert.equal(s.data.books[0].nativeProgressRestore,'pending');
  s.setMode('off');
  await s.client.sync();
  const {applyNativeProgress,edgePdfRecordId}=await import('../src/native-progress.mjs');
  const next=applyNativeProgress(s.data.books,new Map([[edgePdfRecordId(url),{page:12,stamp:1}]]));
  assert.equal(next[0].progress.page,12);
});

test('changing URL preference does not erase an observed progress revision or lose a pending local page',async()=>{
  const s=setup();s.setMode('orna_cloud');
  s.data.books=[book(1)];await s.client.sync();
  s.data.books=[book(45)];s.setPreference('cloud');await s.client.sync();
  assert.equal(s.data.books[0].progress.page,45);assert.equal(s.getRemote().page,45);
  s.data.books=[book(38)];s.setPreference('source');await s.client.sync();
  assert.equal(s.getRemote().page,38);
  s.setRemote({...s.getRemote(),page:72,revision:s.getRemote().revision+1});
  s.data.books=[book(40)];s.setPreference('cloud');await s.client.sync();
  assert.equal(s.data.books[0].progress.page,72);
});

test('read-only foreground sync pulls a remote page or defers the local push without losing the CAS baseline',async()=>{
  const s=setup();s.setMode('orna_cloud');await s.client.sync();
  const key=await recordKey('a',s.data.books[0]);
  s.data.books=[book(44)];
  const before=s.calls.filter(([p])=>p.endsWith('/push')).length;
  await s.client.sync({bookIds:['local'],pullOnly:true});
  assert.equal(s.data.books[0].progress.page,44);assert.equal(s.getRemote().page,12);
  assert.equal(s.calls.filter(([p])=>p.endsWith('/push')).length,before);
  assert.equal(s.data[CLOUD_KEY].known[key].revision,1);
  await s.client.sync({bookIds:['local']});assert.equal(s.getRemote().page,44);
  s.setRemote({...s.getRemote(),page:27,revision:s.getRemote().revision+1});
  await s.client.sync({bookIds:['local'],pullOnly:true});
  assert.equal(s.data.books[0].progress.page,27);
});
