import test from 'node:test';
import assert from 'node:assert/strict';
import {pauseBefore,targets,workerHeader,metrics} from './production-console.mjs';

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

test('leave a full idle window before accumulating 60 session reads',()=>{
  let elapsed=0,requests=0,rests=0;
  const visits=Array.from({length:5},()=>targets.flatMap((t,k)=>[t,targets[(k+1)%targets.length],t])).flat();
  for(const page of visits)for(let i=0;i<2;i++){
    const pause=pauseBefore(elapsed++);
    if(pause>=65000){requests=0;rests++;}
    requests+=['subscription','data'].includes(page.name)?2:1;
    assert.ok(requests<60);
  }
  assert.equal(rests,4);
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
