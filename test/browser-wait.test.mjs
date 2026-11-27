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
