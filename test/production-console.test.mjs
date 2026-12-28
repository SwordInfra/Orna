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
  const visits=[targets.at(-1),...Array.from({length:10},()=>targets).flat()];
  for(const page of visits)for(let i=0;i<2;i++){
    const pause=pauseBefore(elapsed++);
    if(pause>=65000){requests=0;rests++;}
    requests+=['subscription','data'].includes(page.name)?2:1;
    assert.ok(requests<60);
  }
  assert.equal(rests,3);
});
