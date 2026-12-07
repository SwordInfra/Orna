import test from 'node:test';
import assert from 'node:assert/strict';
import {waitForAsync} from './browser-wait.mjs';

test('async browser wait polls resolved values, not truthy promises',async()=>{
  let calls=0;
  const page={evaluate:async (fn,arg)=>fn(arg)};
  const result=await waitForAsync(page,async expected=>++calls===3?{url:expected}:false,'file:///scan.pdf',{polling:1,timeout:1000});
  assert.equal(calls,3);
  assert.deepEqual(result,{url:'file:///scan.pdf'});
});
test('async browser wait rejects an unmet condition and propagates browser errors',async()=>{
  const page={evaluate:async (fn,arg)=>fn(arg)};
  await assert.rejects(waitForAsync(page,async()=>false,undefined,{timeout:15,polling:1}),/timed out/);
  await assert.rejects(waitForAsync(page,async()=>{throw new Error('browser closed')},undefined),/browser closed/);
});

test('context page discovery waits for delayed target attachment and navigation',async()=>{
  const {waitForContextPage}=await import('./browser-wait.mjs');
  const expected='http://127.0.0.1/article#chapter';
  const unrelated={url:()=> 'about:blank',isClosed:()=>false};
  let calls=0;
  const target={url:()=>calls<3?'about:blank':expected,isClosed:()=>false};
  const context={pages:()=>++calls===1?[unrelated]:[unrelated,target]};
  assert.equal(await waitForContextPage(context,expected,{polling:1,timeout:1000}),target);
  assert.equal(calls,3);
  await assert.rejects(waitForContextPage(context,'http://missing.invalid/',{polling:1,timeout:15}),/timed out/);
});

test('cloud mode readiness waits through stale account cache and active refresh',async()=>{
  const {waitForCloudMode}=await import('./browser-wait.mjs');
  const snapshots=[
    {state:'unavailable',syncState:'idle'},
    {state:'enabled',mode:'orna_cloud',syncState:'syncing'},
    {state:'enabled',mode:'orna_cloud',syncState:'never',consentRequired:true}
  ];
  let reads=0;
  assert.deepEqual(await waitForCloudMode(async()=>snapshots[reads++],'orna_cloud',{timeout:1000,polling:1}),snapshots[2]);
  assert.equal(reads,3);
});

test('cloud mode readiness fails closed on persistent unavailable or wrong mode',async()=>{
  const {waitForCloudMode}=await import('./browser-wait.mjs');
  await assert.rejects(waitForCloudMode(async()=>({state:'unavailable',syncState:'error',secret:'do-not-log'}),'orna_cloud',{timeout:15,polling:1}),error=>/cloud mode.*orna_cloud.*unavailable.*error/i.test(error.message)&&!error.message.includes('do-not-log'));
  await assert.rejects(waitForCloudMode(async()=>({state:'disabled',mode:'off',syncState:'idle'}),'orna_cloud',{timeout:15,polling:1}),/disabled/);
  assert.equal((await waitForCloudMode(async()=>({state:'disabled',mode:'off',syncState:'idle'}),'off')).state,'disabled');
});
