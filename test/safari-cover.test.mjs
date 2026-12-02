import test from 'node:test';
import assert from 'node:assert/strict';
import {createSafariCoverRenderer} from '../src/browser/safari-cover.mjs';
import {createCoverJob} from '../src/cover-job.mjs';
import {getBrowserAdapter} from '../src/browser/index.mjs';
const book={id:'a',tracked:true,kind:'pdf',url:'https://example.test/a.pdf'};

test('Safari renderer uses the background document, not tabs or an offscreen API',async()=>{
  const reports=[],calls=[];
  const driver=createSafariCoverRenderer({load:async()=>({renderCoverJob:async(message,{report,signal})=>{
    calls.push(message);assert.equal(signal.aborted,false);report({pageCount:17});return {ok:true,pageCount:17};
  }})});
  const result=await driver.render({book,needPageCount:true,jobId:'j',sourceUrl:'https://example.test/signed'},p=>reports.push(p));
  assert.deepEqual(result,{ok:true,pageCount:17});
  assert.equal(calls[0].sourceUrl,'https://example.test/signed');
  assert.deepEqual(reports,[{pageCount:17}]);
  assert.equal(typeof getBrowserAdapter('Macintosh Version/26.3 Safari/605.1.15').coverRenderer,'function');
  assert.equal(getBrowserAdapter('Chrome/158.0').coverRenderer,null);
  assert.equal(getBrowserAdapter('Edg/158.0').coverRenderer,null);
});
test('cancelled Safari job cannot report success or progress after timeout',async()=>{
  let finish,entered;
  const started=new Promise(r=>entered=r),reports=[];
  const driver=createSafariCoverRenderer({load:async()=>({renderCoverJob:async(_m,{signal,report})=>{
    entered();await new Promise(r=>finish=r);
    report({pageCount:17});assert.equal(signal.aborted,true);return {ok:true,pageCount:17};
  }})});
  const job=driver.render({book,jobId:'a'},p=>reports.push(p));
  await started;driver.cancel('a');finish();
  await assert.rejects(job,/cancel/i);assert.deepEqual(reports,[]);
});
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
