import test from 'node:test';
import assert from 'node:assert/strict';
import {within,pollUntil} from './deadline.mjs';
test('a hung browser operation rejects on its own deadline',async()=>{
 const never=()=>new Promise(()=>{});
 await assert.rejects(within(never,20,'browser close'),/browser close timed out/);
 assert.equal(await within(async()=>42,100,'completed'),42);
 await assert.rejects(within(async()=>{throw Error('original');},100,'failed'),/original/);
});
test('poll deadline includes a probe which never returns',async()=>{
 await assert.rejects(pollUntil(()=>new Promise(()=>{}),20,'activation',1),/activation timed out/);
 let n=0;
 assert.equal(await pollUntil(async()=>++n>=2?'ok':false,100,'retry',1),'ok');
});
