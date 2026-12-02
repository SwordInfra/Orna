import test from 'node:test';
import assert from 'node:assert/strict';
import {waitForRecognizedPage,confirmOptionalAccess} from './chrome-acceptance-wait.mjs';
test('toolbar rendering may initially return no glyph; a wrong recognized page must fail',async()=>{
  let n=0;
  assert.equal((await waitForRecognizedPage(async()=>({page:++n===3?{page:4}:null}),4,{attempts:3,pause:async()=>{}})).page.page,4);
  await assert.rejects(waitForRecognizedPage(async()=>({page:{page:5}}),4,{attempts:3,pause:async()=>{}}),/expected page 4/);
  await assert.rejects(waitForRecognizedPage(async()=>({page:null}),4,{attempts:2,pause:async()=>{}}),/not recognized/);
});
test('wait for native confirmation and retry only after the previous permission request settled',async()=>{
  let requests=0,keys=0,granted=false,pending=false;
  await confirmOptionalAccess({
    granted:async()=>granted,
    request:async()=>{requests++;pending=true;},
    pending:async()=>pending,
    confirm:async()=>{keys++;pending=false;if(keys===2)granted=true;},
    pause:async()=>{}
  });
  assert.equal(requests,2);assert.equal(keys,2);
  await assert.rejects(confirmOptionalAccess({
    granted:async()=>false,request:async()=>{},pending:async()=>true,confirm:async()=>{},pause:async()=>{}
  }),/did not settle/);
});

test('native scroll uses desktop wheel input toward the actual viewer page',async()=>{
  const {scrollNativePage}=await import('./chrome-acceptance-wait.mjs');
  let page=7;const inputs=[];
  const result=await scrollNativePage({readPage:async()=>page,scroll:async(direction,notches)=>{inputs.push([direction,notches]);page+=direction;},expected:7,targetPage:3,pause:async()=>{}});
  assert.equal(result,3);
  assert.deepEqual(inputs.map(x=>x[0]),[-1,-1,-1,-1]);
  assert.equal(inputs.at(-1)[1],1);
  await assert.rejects(scrollNativePage({readPage:async()=>7,scroll:async()=>{},expected:7,targetPage:3,attempts:2,pause:async()=>{}}),/native page did not change/);
});

test('upgrade readiness waits for the exact enabled registration, not worker disappearance',async()=>{
  const {waitForUpgradeRegistration}=await import('./chrome-acceptance-wait.mjs');
  const states=[null,{version:'0.0.48',state:'ENABLED'},{version:'0.0.57',state:'DISABLED'},{version:'0.0.57',state:'ENABLED'}];
  let i=0;
  const result=await waitForUpgradeRegistration(async()=>states[i++],'0.0.57',{attempts:4,pause:async()=>{}});
  assert.deepEqual(result,states[3]);
  assert.equal(i,4);
  await assert.rejects(waitForUpgradeRegistration(async()=>({version:'0.0.48',state:'ENABLED'}),'0.0.57',{attempts:2,pause:async()=>{}}),/0\.0\.57.*0\.0\.48/);
  await assert.rejects(waitForUpgradeRegistration(async()=>({version:'0.0.57',state:'DISABLED'}),'0.0.57',{attempts:2,pause:async()=>{}}),/DISABLED/);
});
