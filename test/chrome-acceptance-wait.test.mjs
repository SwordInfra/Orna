import test from 'node:test';
import assert from 'node:assert/strict';
test('Reader scroll uses desktop wheel input toward the actual viewer page',async()=>{
  const {scrollReaderPage}=await import('./chrome-acceptance-wait.mjs');
  let page=7;const inputs=[];
  const result=await scrollReaderPage({readPage:async()=>page,scroll:async(direction,notches)=>{inputs.push([direction,notches]);page+=direction;},expected:7,targetPage:3,pause:async()=>{}});
  assert.equal(result,3);
  assert.deepEqual(inputs.map(x=>x[0]),[-1,-1,-1,-1]);
  assert.equal(inputs.at(-1)[1],1);
  await assert.rejects(scrollReaderPage({readPage:async()=>7,scroll:async()=>{},expected:7,targetPage:3,attempts:2,pause:async()=>{}}),/Reader page did not change/);
});
