import test from 'node:test';
import assert from 'node:assert/strict';
import {changedOnlineIds,createCloudLifecycle} from '../src/cloud-lifecycle.mjs';

const pdf=(id,page,url='https://example.test/'+id+'.pdf')=>({id,tracked:true,kind:'pdf',url,progress:{page}});
test('only actual page changes to tracked online PDFs schedule sync',()=>{
  const local=pdf('local',3,'file:///tmp/a.pdf');
  const online=pdf('online',3);
  const web={...pdf('web',3),kind:'web'};
  const untracked={...pdf('untracked',3),tracked:false};
  const before=[local,online,web,untracked];
  const next=before.map(b=>({...b,progress:{page:4}}));
  assert.deepEqual(changedOnlineIds(before,next),['online']);
  assert.deepEqual(changedOnlineIds(before,before.map(b=>({...b,progress:{page:3},title:'edited'}))),[]);
});
test('debounce coalesces page changes, close flushes and failures remain retryable',async()=>{
  let timer, calls=[],fail=false;
  const life=createCloudLifecycle(async ids=>{calls.push(ids);if(fail)throw Error('offline');},{
    schedule:fn=>{timer=fn;return 1;},cancel:()=>{timer=undefined;}
  });
  life.mark(['a']);life.mark(['a','b']);
  assert.deepEqual(calls,[]);
  await timer();
  assert.deepEqual(calls,[['a','b']]);
  life.mark(['c']);fail=true;
  await life.flush();
  assert.equal(timer,undefined);
  fail=false;await life.flush();
  assert.deepEqual(calls,[['a','b'],['c'],['c']]);
  await life.flush();assert.equal(calls.length,3);
});
test('target batches stay bounded at twenty',async()=>{
  const calls=[];
  const life=createCloudLifecycle(async ids=>{calls.push(ids);},{schedule:()=>1,cancel:()=>{}});
  life.mark(Array.from({length:45},(_,i)=>String(i)));
  await life.flush();
  assert.deepEqual(calls.map(x=>x.length),[20,20,5]);
});
test('a debounce firing during an in-flight sync still flushes the new page',async()=>{
  let release, timer;
  const calls=[];
  const life=createCloudLifecycle(async ids=>{
    calls.push(ids);
    if(ids[0]==='a')await new Promise(resolve=>{release=resolve;});
  },{schedule:fn=>{timer=fn;return 1;},cancel:()=>{}});
  life.mark(['a']);
  const first=timer();
  life.mark(['b']);
  const second=timer();
  release();
  await Promise.all([first,second]);
  assert.deepEqual(calls,[['a'],['b']]);
});
