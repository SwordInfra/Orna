import test from 'node:test';
import assert from 'node:assert/strict';
import {createCoverJob} from '../src/cover-job.mjs';
const book={id:'a',tracked:true,kind:'pdf',url:'https://example.test/a.pdf'};

test('shared cover job retains actual page count after render error, and reuses cloud source',async()=>{
  const reports=[],calls=[];
  const render=createCoverJob({ensureCover:async(b,opts)=>{
    calls.push([b,opts.sourceUrl,opts.cloudSource]);opts.onPageCount(17);throw Error('canvas failed');
  }});
  const result=await render({book,sourceUrl:'https://example.test/signed',needPageCount:true},{report:p=>reports.push(p)});
  assert.deepEqual(result,{ok:false,pageCount:17,error:'canvas failed'});
  assert.deepEqual(calls,[[book,'https://example.test/signed',true]]);
  assert.deepEqual(reports,[{pageCount:17}]);
});
test('shared web cover job never caches a result after cancellation',async()=>{
  const controller=new AbortController();let writes=0;
  const render=createCoverJob({getCoverBlob:async()=>null,generateWebCover:async()=>{controller.abort();return new Blob(['x']);},putCover:async()=>writes++});
  await assert.rejects(render({book:{...book,kind:'web'}},{signal:controller.signal}),{name:'AbortError'});
  assert.equal(writes,0);
});
