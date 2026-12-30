import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createOpeningCanvasCache,openingCanvas} from '../src/reader/opening-canvas.mjs';
import {renderReaderPage} from '../src/reader/render.mjs';

const image=()=>({key:JSON.stringify([7,1,1,100,150]),png:new Uint8Array([1,2,3]).buffer});
const plain={EncryptFilterName:null,IsAcroFormPresent:false,IsXFAPresent:false};
const dimensions={width:100,height:150};
function send(reply,data=image()){
  reply.ref();
  const closed=once(reply,'close');
  reply.postMessage(data);
  return closed;
}

test('a single worker canvas expires and is bound to the same book and verified bytes',async t=>{
  t.mock.timers.enable({apis:['Date','setTimeout']});
  const cache=createOpeningCanvasCache();
  t.after(()=>cache.clear());
  assert.equal(cache.attach('book',undefined),undefined);
  for(const [id,proof,expire] of [['book','v1',false],['other','v1',false],['book','v2',false],['book','v1',true]]){
    const {reply}=cache.attach('book','v1');
    await send(reply);
    if(expire)t.mock.timers.tick(30001);
    const next=cache.attach(id,proof);
    assert.deepEqual(next.image,id==='book'&&proof==='v1'&&!expire?image():undefined);
    next.reply.close();cache.clear();
  }
});

test('removal invalidates both a saved canvas and a queued reply, including reuse',async t=>{
  const cache=createOpeningCanvasCache();
  t.after(()=>cache.clear());
  for(const action of ['remove','reset','late','reuse']){
    const {reply}=cache.attach('book','v1');
    const stored=send(reply);
    if(action==='late')cache.clear('book');
    await stored;
    if(action==='remove')cache.clear('book');
    if(action==='reset')cache.clear();
    if(action==='reuse'){
      const next=cache.attach('book','v1');
      assert.deepEqual(next.image,image());
      const closed=send(next.reply,{reuse:true});
      cache.clear('book');
      await closed;
    }
    const next=cache.attach('book','v1');
    assert.equal(next.image,undefined);
    next.reply.close();cache.clear();
  }
});

function fixture(t){
  const previous=Object.getOwnPropertyDescriptor(globalThis,'createImageBitmap');
  t.after(()=>{if(previous)Object.defineProperty(globalThis,'createImageBitmap',previous);else delete globalThis.createImageBitmap;});
  const bitmap={...dimensions,close:t.mock.fn()},drawImage=t.mock.fn(),render=t.mock.fn(()=>({promise:Promise.resolve()}));
  globalThis.createImageBitmap=t.mock.fn(async()=>bitmap);
  const page={pageNumber:7,getViewport:()=>dimensions,render};
  const canvas={...dimensions,style:{},getContext:()=>({drawImage}),toBlob:done=>done(new Blob([image().png],{type:'image/png'}))};
  const messages=[],reply={postMessage:data=>messages.push(data),close(){}};
  const document=new AbortController(),pageAbort=new AbortController();
  const cache=(info=plain,previous=image())=>openingCanvas({reply,image:previous},{getMetadata:async()=>({info})},document.signal);
  return {page,canvas,drawImage,bitmap,messages,cache,document,pageAbort,signal:pageAbort.signal};
}

test('same opening page reuses original pixels, every page or layout mismatch renders normally',async t=>{
  const {page,canvas,drawImage,bitmap,messages,cache,signal}=fixture(t);
  const cold=cache(plain,null);
  await renderReaderPage(page,canvas,{signal,openingCache:cold});
  await cold.save(canvas,signal);
  assert.deepEqual(messages,[image()]);
  const warm=cache(plain,messages[0]);
  await renderReaderPage(page,canvas,{signal,openingCache:warm});
  await warm.save(canvas,signal);
  assert.equal(page.render.mock.callCount(),1);
  assert.deepEqual(drawImage.mock.calls[0].arguments,[bitmap,0,0]);
  assert.equal(bitmap.close.mock.callCount(),1);
  assert.deepEqual(messages[1],{reuse:true});
  for(const [number,scale,dpr,width,height] of [[8,1,1,100,150],[7,2,1,100,150],[7,1,2,100,150],[7,1,1,101,150],[7,1,1,100,151]]){
    const next=cache();
    assert.equal(await next.restore({width,height},number,scale,dpr,signal),false);
    next.close();
  }
  assert.equal(createImageBitmap.mock.callCount(),1);
});

test('protected, interactive or unknown documents never decode or save page contents',async t=>{
  const {canvas,cache,messages,signal}=fixture(t);
  for(const info of [{...plain,EncryptFilterName:'Standard'},{...plain,IsAcroFormPresent:true},{...plain,IsXFAPresent:true},{},null]){
    const entry=cache(info);
    assert.equal(await entry.restore(canvas,7,1,1,signal),false);
    await entry.save(canvas,signal);
  }
  assert.equal(createImageBitmap.mock.callCount(),0);
  assert.deepEqual(messages,[]);
});

test('an invalid image or mismatched decoded dimensions fall back to PDF.js',async t=>{
  const {page,canvas,cache,signal,bitmap,drawImage}=fixture(t);
  createImageBitmap.mock.mockImplementationOnce(async()=>{throw Error('invalid PNG');});
  bitmap.width++;
  for(let i=0;i<2;i++){
    const openingCache=cache();
    await renderReaderPage(page,canvas,{openingCache,signal});
    openingCache.close();
  }
  assert.equal(page.render.mock.callCount(),2);
  assert.equal(drawImage.mock.callCount(),0);
  assert.equal(bitmap.close.mock.callCount(),1);
});

test('cancelling a page while decoding releases the bitmap without drawing or saving it',async t=>{
  const {canvas,cache,signal,bitmap,pageAbort,drawImage,messages}=fixture(t);
  const entry=cache(),started=Promise.withResolvers(),pending=Promise.withResolvers();
  createImageBitmap.mock.mockImplementation(()=>{started.resolve();return pending.promise;});
  const restoring=entry.restore(canvas,7,1,1,signal);
  await started.promise;
  pageAbort.abort();
  pending.resolve(bitmap);
  assert.equal(await restoring,false);
  await entry.save(canvas,signal);
  assert.equal(bitmap.close.mock.callCount(),1);
  assert.equal(drawImage.mock.callCount(),0);
  assert.deepEqual(messages,[]);
});

test('a slow decode cannot overwrite the normal PDF.js fallback after the deadline',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {page,canvas,cache,signal,bitmap,drawImage,messages}=fixture(t);
  const started=Promise.withResolvers(),pending=Promise.withResolvers(),openingCache=cache();
  createImageBitmap.mock.mockImplementation(()=>{started.resolve();return pending.promise;});
  const rendering=renderReaderPage(page,canvas,{signal,openingCache});
  await started.promise;
  t.mock.timers.tick(81);
  await rendering;
  assert.equal(page.render.mock.callCount(),1);
  pending.resolve(bitmap);
  await pending.promise;
  await openingCache.save(canvas,signal);
  assert.equal(bitmap.close.mock.callCount(),1);
  assert.equal(drawImage.mock.callCount(),0);
  assert.deepEqual(messages,[]);
});

test('oversize canvases and encoded PNGs are discarded without reducing resolution',async t=>{
  const {canvas,cache,signal,messages}=fixture(t);
  const large=cache(plain,null),toBlob=t.mock.fn();
  const oversized={width:4000,height:2001,toBlob};
  assert.equal(large.restore(oversized,7,1,2,signal),false);
  await large.save(oversized,signal);
  assert.equal(toBlob.mock.callCount(),0);
  const complex=cache(plain,null);
  assert.equal(complex.restore(canvas,7,1,1,signal),false);
  canvas.toBlob=done=>done(new Blob([new Uint8Array(2*1024*1024+1)],{type:'image/png'}));
  await complex.save(canvas,signal);
  assert.deepEqual(messages,[]);
});

test('the same 2x screen can reuse a full-size opening canvas within its pixel budget',async t=>{
  const {canvas,cache,signal,bitmap,drawImage}=fixture(t);
  const dimensions={width:2150,height:2784};
  Object.assign(bitmap,dimensions);
  Object.assign(canvas,dimensions);
  const previous={...image(),key:JSON.stringify([7,1.75,2,2150,2784])};
  const entry=cache(plain,previous);
  assert.equal(await entry.restore(canvas,7,1.75,2,signal),true);
  assert.deepEqual(drawImage.mock.calls[0].arguments,[bitmap,0,0]);
  entry.close();
});
