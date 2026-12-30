import test from 'node:test';
import assert from 'node:assert/strict';
import {openCloudRanges} from '../src/reader/range-source.mjs';
import {PDF_BLOCK_SIZE} from '../src/reader/loading.mjs';

const block=1024*1024;
const url='https://storage.example.test/object.pdf?temporary';
const whole=200*block+23;
function part(begin,length=whole,{etag='"edition-a"',bytes,headers}={}){
  const size=Math.min(length-begin,block);
  return new Response(bytes??new Uint8Array(size),{status:206,headers:{
    'Content-Range':'bytes '+begin+'-'+(begin+size-1)+'/'+length,'Content-Length':String(size),
    ...(etag?{ETag:etag}:{}),...headers
  }});
}
const open=(fetcher,opts={})=>openCloudRanges({getUrl:()=>url,signal:new AbortController().signal,
  current:async()=>true,renew:async()=>assert.fail('unexpected grant refresh'),fetcher,...opts});

test('all cloud sizes request the same first MiB, then only the blocks requested',async()=>{
  assert.equal(PDF_BLOCK_SIZE,block);
  for(const length of [19,block,whole,1024*block]){
    const ranges=[];
    const source=await open(async(u,options)=>{
      assert.equal(u,url);
      assert.equal(options.credentials,'omit');assert.equal(options.redirect,'error');
      assert.equal(options.referrerPolicy,'no-referrer');assert.equal(options.cache,'no-store');
      ranges.push(options.headers.Range);
      return part(parseInt(options.headers.Range.slice(6)),length);
    });
    assert.deepEqual(ranges,['bytes=0-1048575']);
    if(length<=block){assert.equal(source.byteLength,length);continue;}
    assert.equal(source.initialData.length,block);
    assert.equal(source.length,length);
    const last=Math.floor((length-1)/block)*block;
    assert.equal((await source.read(last,length)).byteLength,length-last);
    assert.equal((await source.read(block,2*block)).length,block);
    assert.deepEqual(ranges.slice(1),['bytes='+last+'-'+(length-1),'bytes=1048576-2097151']);
  }
});

test('a server that ignores Range returns the original response once',async()=>{
  let calls=0;
  const bytes=await open(async()=>{calls++;return new Response('valid response');});
  assert.equal(new TextDecoder().decode(bytes),'valid response');
  assert.equal(calls,1);
});

test('discard an unverifiable first range before consuming one complete response',async()=>{
  for(const etag of [null,'W/"edition-a"']){
    const requests=[];
    const data=await open(async(u,{headers})=>{
      requests.push(headers?.Range);
      return headers?part(0,whole,{etag}):new Response('full');
    });
    assert.deepEqual(requests,['bytes=0-1048575',undefined]);
    assert.equal(new TextDecoder().decode(data),'full');
  }
  await assert.rejects(open(async()=>part(0,whole,{etag:null})));
});

test('never combine changed, malformed, unbounded or compressed ranges',async()=>{
  for(const response of [
    ()=>part(block,whole+1),()=>part(block,whole,{etag:'"edition-b"'}),
    ()=>part(block,whole,{etag:'W/"edition-a"'}),()=>part(block,whole,{etag:null}),
    ()=>part(block,whole,{headers:{'Content-Encoding':'gzip'}}),
    ()=>part(block,whole,{bytes:new Uint8Array(2)}),()=>part(0),
    ()=>new Response('not a range'),()=>new Response(null,{status:416})
  ]){
    let i=0;
    const source=await open(async()=>++i===1?part(0):response());
    await assert.rejects(source.read(block,2*block));
    assert.equal(i,2);
  }
  await assert.rejects(open(async()=>part(0,1024*block+1)));
  await assert.rejects(open(async()=>part(0,whole,{headers:{'Content-Range':'bytes 0-1048575/*'}})));
});

test('reopen cached first block without a request, no stale data after revocation or abort',async()=>{
  let allowed=true,calls=0;
  const controller=new AbortController();
  const cached=await open(async()=>part(0));
  const source=await open(async()=>{calls++;return part(block);},{cached,current:async()=>allowed,signal:controller.signal});
  assert.equal(calls,0);
  await assert.rejects(source.read(1,2));
  await assert.rejects(source.read(0,2*block));
  allowed=false;await assert.rejects(source.read(block,2*block));assert.equal(calls,0);
  allowed=true;controller.abort();await assert.rejects(source.read(block,2*block));assert.equal(calls,0);
});

test('concurrent expiry refreshes a grant once and retries only the requested blocks',async()=>{
  let active=url,renewals=0;
  const cached=await open(async()=>part(0));
  const source=await open(async(u,{headers})=>{
    if(u===url)return new Response(null,{status:403});
    return part(parseInt(headers.Range.slice(6)));
  },{cached,getUrl:()=>active,renew:async()=>{renewals++;await new Promise(r=>setTimeout(r,10));active=url+'2';}});
  await Promise.all([source.read(block,2*block),source.read(2*block,3*block)]);
  assert.equal(renewals,1);
  let tries=0;
  await assert.rejects(open(async()=>{tries++;return new Response(null,{status:403});},{renew:async()=>{}}));
  assert.equal(tries,2);
});
