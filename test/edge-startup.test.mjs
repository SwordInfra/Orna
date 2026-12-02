import test from 'node:test';
import assert from 'node:assert/strict';
import {waitEdgeCDP,startEdgeWithRetry} from './edge-startup.mjs';

test('startup waits for a valid port and a reachable browser endpoint',async()=>{
 let reads=0,requests=0;
 const result=await waitEdgeCDP({readPort:async()=>['','12345\n/devtools/browser/a','12345\n/devtools/browser/a'][reads++],
  fetchVersion:async port=>{assert.equal(port,12345);return ++requests===1?null:{webSocketDebuggerUrl:'ws://127.0.0.1:12345/devtools/browser/a'}},
  processState:()=>null,pause:async()=>{},now:()=>reads,timeout:10});
 assert.equal(result.port,12345);assert.equal(reads,3);
});
test('early browser exit fails immediately with diagnostics',async()=>{
 await assert.rejects(waitEdgeCDP({readPort:()=>assert.fail('must not read'),fetchVersion:()=>assert.fail('must not fetch'),
  processState:()=> 'exit=1: launch failed',pause:async()=>{},timeout:10}),/launch failed/);
});
test('timeout preserves the last startup diagnostic',async()=>{
 let tick=0;
 await assert.rejects(waitEdgeCDP({readPort:async()=>{throw Error('ENOENT')},fetchVersion:()=>assert.fail('must not fetch'),
  processState:()=>null,pause:async()=>{tick++},now:()=>tick,timeout:2,diagnostic:()=> 'Edge stderr sample'}),/ENOENT.*Edge stderr sample/s);
});
test('one startup retry occurs only after the failed process has stopped',async()=>{
 const trace=[];
 const launch=async n=>{trace.push('launch'+n);return {stop:async()=>trace.push('stop'+n),ready:async()=>{if(n===1)throw Error('CDP unavailable');return {port:12345}}}};
 const value=await startEdgeWithRetry(launch,{pause:async()=>{},onFailure:(_e,n)=>trace.push('failure'+n)});
 assert.equal(value.info.port,12345);assert.deepEqual(trace,['launch1','failure1','stop1','launch2']);
});
test('repeated startup failure is not accepted and failed cleanup prevents retry',async()=>{
 let launches=0,stops=0;
 await assert.rejects(startEdgeWithRetry(async()=>{launches++;return {ready:async()=>{throw Error('no CDP')},stop:async()=>{stops++}}},{pause:async()=>{}}),/no CDP/);
 assert.equal(launches,2);assert.equal(stops,2);
 launches=0;
 await assert.rejects(startEdgeWithRetry(async()=>{launches++;return {ready:async()=>{throw Error('no CDP')},stop:async()=>{throw Error('cannot stop')}}},{pause:async()=>{}}),/cannot stop/);
 assert.equal(launches,1);
});
