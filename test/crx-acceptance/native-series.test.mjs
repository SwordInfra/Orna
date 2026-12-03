import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyNativeSeries} from './native-series.mjs';
const versions=['0.0.66','0.0.67','0.0.68','0.0.69','0.0.70','0.0.71'];
function fixture(){
 let active=versions[0],offered=active,pid=42;
 const calls=[],rounds=[];
 return {calls,rounds,options:{
  versions,processId:()=>pid,verify:async v=>active===v,
  publish:async v=>{calls.push(['publish',v]);offered=v;},
  request:async v=>{calls.push(['request',v]);return {status:'update_available',details:{version:offered}};},
  ready:async v=>{calls.push(['ready',v]);return offered;},
  activate:async v=>{calls.push(['reload',v]);active=v;},
  retain:async()=>true,record:async r=>rounds.push({...r}),now:()=>1000
 },restart:()=>pid++};
}
test('five consecutive actual-version transitions require one check and one reload each, in one browser process',async()=>{
 const x=fixture();const r=await verifyNativeSeries(x.options);
 assert.equal(r.length,5);assert.ok(r.every(r=>r.status==='passed'&&r.dataRetained&&r.pid===42));
 assert.deepEqual(x.calls,versions.slice(1).flatMap(v=>[['publish',v],['request',v],['ready',v],['reload',v]]));
});
test('throttling on a subsequent upgrade is a failure, never retried or hidden',async()=>{
 const x=fixture(),request=x.options.request;
 x.options.request=async v=>v===versions[2]?{status:'throttled'}:request(v);
 await assert.rejects(()=>verifyNativeSeries(x.options),/throttled/);
 assert.equal(x.rounds.at(-1).status,'failed');
 assert.equal(x.rounds.at(-1).nativeCheck.status,'throttled');
 assert.equal(x.calls.filter(c=>c[0]==='reload').length,1);
});
test('wrong event, wrong running version, data loss, process restart and incomplete sequence fail',async()=>{
 for(const patch of [{ready:async()=>versions[0]},{activate:async()=>{}},{retain:async()=>false},{versions:versions.slice(0,3)}]){
  const x=fixture();await assert.rejects(()=>verifyNativeSeries({...x.options,...patch}));
 }
 const x=fixture();x.options.activate=async()=>x.restart();
 await assert.rejects(()=>verifyNativeSeries(x.options),/process changed/);
});
