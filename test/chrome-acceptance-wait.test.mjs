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
