import test from 'node:test';
import assert from 'node:assert/strict';
import {summarize,validateRead,pauseBefore,targets,workerHeader,metrics} from './production-console.mjs';

test('console comparisons require explicit Worker UUIDs and cover all six destinations',()=>{
  const id='00000000-0000-4000-8000-000000000000';
  assert.equal(workerHeader(id),'swordlab-website="'+id+'"');
  for(const value of ['',id+'\n',id+',x','https://example.org'])assert.throws(()=>workerHeader(value));
  assert.equal(new Set(targets.map(t=>t.path)).size,6);
  assert.ok(targets.every(t=>t.path.startsWith('/console/orna/')));
});

test('measure only known operations and never export URLs or arbitrary resource names',()=>{
  const data=metrics({responseStart:82,domContentLoadedEventEnd:144},[
    {name:'https://swordlab.dev/api/auth/get-session?private',startTime:51,responseEnd:122,transferSize:123},
    {name:'https://other.invalid/api/auth/get-session',transferSize:0},
    {name:'https://swordlab.dev/api/products/orna/unknown/private',transferSize:0},
    {name:'https://swordlab.dev/assets/private.js',transferSize:0}
  ]);
  assert.equal(data.sessionCount,1);
  assert.equal(data.cachedAssets,1);
  assert.equal(data.firstApi,51);
  assert.equal(data.lastApi,122);
  assert.equal(data.ttfb,82);
  assert.doesNotMatch(JSON.stringify(data),/private|other|https/);
});

test('cooldown follows observed session traffic, even if a version never queries get-session',()=>{
  assert.equal(pauseBefore(0),0);
  assert.equal(pauseBefore(47),0);
  assert.equal(pauseBefore(49),65000);
});

test('read contracts are optional and symmetric across deployments',()=>{
  const t=targets[0];
  const old={sessions:[200],calls:[{op:'session'},...t.apis.map(op=>({op}))]};
  const single={sessions:[],calls:[{op:'console/v1/open/cloud'}]};
  for(const data of [old,single,{sessions:[],calls:[]}]){
    assert.equal(validateRead(t,data,'none'),null);
  }
  assert.equal(validateRead(t,single,'single'),null);
  assert.equal(validateRead(t,old,'single'),'contract');
  assert.equal(validateRead(t,{sessions:[],calls:[...single.calls,...single.calls]},'single'),'contract');
  assert.equal(validateRead(t,{...single,sessions:[401]},'none'),'session');
  assert.throws(()=>validateRead(t,single,'invalid'));
});

test('direct and API timing split DNS, TCP and TLS without counting TLS twice',()=>{
  const entry={startTime:2,domainLookupStart:3,domainLookupEnd:7,connectStart:7,
    secureConnectionStart:17,connectEnd:35,requestStart:38,responseStart:80,responseEnd:93};
  const m=metrics(entry,[{...entry,name:'https://swordlab.dev/api/auth/get-session'}]);
  assert.deepEqual(m.network,{dns:4,tcp:10,tls:18,wait:42,download:13});
  assert.deepEqual(m.calls[0].network,m.network);
  assert.equal(metrics(null,[]).network,null);
  const reused=metrics({...entry,connectStart:2,connectEnd:2,secureConnectionStart:0},[]);
  assert.equal(reused.network.tls,0);
  assert.equal(reused.network.tcp,0);
});

test('use median and nearest rank P95 and include slow samples',()=>{
  const values=Array.from({length:20},(_,i)=>i+1);
  assert.deepEqual(summarize([...values].reverse()),{n:20,p50:10.5,p95:19});
});

test('same-document resource timing excludes prior visits and starts at click',()=>{
  const data=metrics(null,[100,600].map(startTime=>({
    name:'https://swordlab.dev/api/products/orna/devices',startTime,responseEnd:startTime+70
  })),550);
  assert.equal(data.firstApi,50);
  assert.equal(data.lastApi,120);
  assert.equal(data.ttfb,null);
  assert.equal(data.calls.length,1);
});

test('server timing keeps only console durations and excludes descriptions and unrelated metrics',()=>{
  const name='https://swordlab.dev/api/products/orna/devices';
  const resource={name,startTime:3,responseEnd:160,serverTiming:[
    {name:'auth',duration:53.5,description:'sensitive'},
    {name:'d1',duration:47},{name:'app',duration:1},{name:'total',duration:102},
    {name:'other',duration:2},{name:'cfCacheStatus',duration:0}
  ]};
  const {calls}=metrics(null,[resource]);
  assert.deepEqual(calls[0].timing,{auth:53.5,d1:47,app:1,total:102});
  assert.deepEqual(metrics(null,[{...resource,serverTiming:undefined}]).calls[0],{op:'devices',start:3,end:160});
});

test('console page requests are allowlisted, measured once and expose only numeric phases',()=>{
  const list=['cloud','devices','unknown','cloud/detail'];
  const calls=metrics(null,list.map(name=>({
    name:'https://swordlab.dev/api/products/orna/console/v1/open/'+name,
    startTime:5,responseEnd:90,serverTiming:[{name:'init',duration:3},{name:'lookup',duration:43},{name:'cold',duration:1},{name:'secret',duration:17}]
  }))).calls;
  assert.deepEqual(calls.map(c=>c.op),['console/v1/open/cloud','console/v1/open/devices']);
  assert.deepEqual(calls[0].timing,{init:3,lookup:43,cold:1});
});

test('startup diagnostics isolate pre-ready script transfers and main-thread overlap',async()=>{
  const {startup}=await import('./production-console.mjs');
  const js=(path,startTime,responseEnd)=>({name:'https://swordlab.dev'+path,startTime,responseEnd,initiatorType:'link'});
  const entries=[js('/assets/orna-authorizations.js?code=private',21.2,120),
    js('/assets/site-copy.mjs',30,54),js('/assets/orna-authorization-state.mjs',70,160),
    js('/assets/orna-settings.js',161,175),js('/assets/not-listed.js',23,140),
    {...js('/assets/orna-devices.js',1,97),name:'https://other.invalid/assets/orna-devices.js'}];
  const data=startup(entries,150,[{startTime:90,duration:55},{startTime:146,duration:88},{startTime:161,duration:80}]);
  assert.deepEqual(data.modules,{'orna-authorizations.js':120,'site-copy.mjs':54});
  assert.equal(data.longTaskMs,59);
  assert.equal(data.longTasks,2);
  assert.doesNotMatch(JSON.stringify(data),/private|other|not-listed|https/);
  assert.equal(startup([],50,null).longTaskMs,null);
  assert.equal(startup([],50,[]).longTaskMs,0);
});
