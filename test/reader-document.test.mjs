import test from 'node:test';
import assert from 'node:assert/strict';
import {openReaderDocument} from '../src/reader/document.mjs';
const data=()=>new Uint8Array([37,80,68,70]);
function fixture(overrides={}){
  let destroys=0,options;
  const pdf={numPages:12,...overrides.pdf};
  const task={promise:Promise.resolve(pdf),destroy:async()=>{destroys++},...overrides.task};
  const getDocument=o=>{options=o;return task;};
  return {deps:{getDocument,resourceUrl:path=>'extension://fixture/'+path},get destroys(){return destroys},get options(){return options},task,pdf};
}
test('opens supplied bytes locally with packaged assets and no executable PDF JS',async()=>{
  const f=fixture(),bytes=data();
  const session=await openReaderDocument(bytes,f.deps);
  assert.equal(session.pdf,f.pdf);
  assert.equal(f.options.data,bytes);
  assert.equal(f.options.isEvalSupported,false);
  assert.equal(f.options.cMapUrl,'extension://fixture/vendor/cmaps/');
  assert.equal(f.options.useWorkerFetch,false);
  await Promise.all([session.close(),session.close()]);
  assert.equal(f.destroys,1);
});
test('never accepts URL strings or empty data as implicit network input',async()=>{
  const f=fixture();
  await assert.rejects(openReaderDocument('https://example.test/a.pdf',f.deps),/bytes/i);
  await assert.rejects(openReaderDocument(new Uint8Array(),f.deps),/bytes/i);
  assert.equal(f.options,undefined);
});
test('failed PDF load destroys the loading task',async()=>{
  const f=fixture({task:{promise:Promise.reject(new Error('malformed'))}});
  await assert.rejects(openReaderDocument(data(),f.deps),/malformed/);
  assert.equal(f.destroys,1);
});
test('aborted opening destroys task and refuses to return a session',async()=>{
  const controller=new AbortController();
  let resolve;
  const f=fixture({task:{promise:new Promise(r=>resolve=r)}});
  const opening=openReaderDocument(data(),{...f.deps,signal:controller.signal});
  controller.abort(new Error('revoked'));resolve(f.pdf);
  await assert.rejects(opening,/revoked/);
  assert.equal(f.destroys,1);
});
test('abort after load closes the task, repeated close is safe',async()=>{
  const f=fixture(),controller=new AbortController();
  const session=await openReaderDocument(data(),{...f.deps,signal:controller.signal});
  controller.abort();await session.close();assert.equal(f.destroys,1);
});
test('forwards a password challenge to caller without persisting the password',async()=>{
  let resolve;
  const f=fixture({task:{promise:new Promise(r=>resolve=r)}});
  let challenge;
  const opening=openReaderDocument(data(),{...f.deps,onPassword:async reason=>{challenge=reason;return 'secret';}});
  f.task.onPassword(password=>{assert.equal(password,'secret');resolve(f.pdf);},2);
  const session=await opening;assert.equal(challenge,2);await session.close();
  assert.equal(Object.hasOwn(f.options,'password'),false);
});

class Transport {
  constructor(length,initialData,done){
    Object.assign(this,{length,initialData,done,replies:[]});
  }
  onDataRange(begin,chunk){this.replies.push([begin,...chunk]);}
}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function rangeSource(read){
  return {initialData:data(),length:23,chunkSize:4,read};
}
test('on-demand input handles multiple aligned chunks, concurrent ranges and a short tail',async()=>{
  const f=fixture(),calls=[],waiting=[];
  const source=rangeSource((begin,end)=>{
    calls.push([begin,end]);
    return new Promise(resolve=>waiting.push(()=>resolve(Uint8Array.from({length:end-begin},(_,i)=>begin+i))));
  });
  const session=await openReaderDocument(source,{...f.deps,PDFDataRangeTransport:Transport});
  const {range,rangeChunkSize,disableAutoFetch,disableStream}=f.options;
  assert.equal(range.initialData,source.initialData);
  assert.deepEqual([range.length,range.done,rangeChunkSize,disableAutoFetch,disableStream],[23,true,4,true,true]);
  assert.ok(!('data' in f.options||'url' in f.options));
  range.requestDataRange(4,20);
  range.requestDataRange(20,23);
  await tick();
  assert.deepEqual(calls,[[4,8],[8,12],[12,16]]);
  waiting.pop()();waiting.pop()();await tick();
  assert.deepEqual(calls.slice(3),[[16,20],[20,23]]);
  waiting.pop()();waiting.pop()();await tick();
  assert.deepEqual(range.replies,[[20,20,21,22]]);
  waiting.pop()();await tick();
  assert.deepEqual(range.replies[1],[4,...Array.from({length:16},(_,i)=>4+i)]);
  await session.close();
});
test('invalid range descriptors never reach PDF.js',async()=>{
  const f=fixture(),source=rangeSource(()=>{});
  for(const change of [{length:Infinity},{length:0},{chunkSize:0},{read:null},{initialData:new Uint8Array(1)}]){
    await assert.rejects(openReaderDocument({...source,...change},{...f.deps,PDFDataRangeTransport:Transport}));
  }
  await assert.rejects(openReaderDocument(source,f.deps));
  assert.equal(f.options,undefined);
});
test('a short range rejects a pending document even if PDF.js never settles',async()=>{
  const f=fixture({task:{promise:new Promise(()=>{})}});
  const opening=openReaderDocument(rangeSource(async()=>new Uint8Array(1)),{...f.deps,PDFDataRangeTransport:Transport});
  f.options.range.requestDataRange(4,8);
  await assert.rejects(opening,/range/i);
  assert.equal(f.destroys,1);
});
test('a failed or cancelled range during startup discards the dedicated worker without waiting for PDF.js',async()=>{
  for(const cancel of [false,true]){
    const f=fixture({task:{promise:new Promise(()=>{})}}),controller=new AbortController();
    let interrupted=0;
    const source=rangeSource(async()=>{
      if(cancel)controller.abort(Error('revoked'));
      throw Error('expired');
    });
    const opening=openReaderDocument(source,{
      ...f.deps,PDFDataRangeTransport:Transport,signal:controller.signal,abortPendingRange(){interrupted++;}
    });
    f.options.range.requestDataRange(4,8);
    await assert.rejects(opening,cancel?/revoked/:/expired/);
    assert.equal(interrupted,1);
    assert.equal(f.destroys,0);
  }
});
test('a failed range after opening signals the reader only once and destroys the session',async()=>{
  const f=fixture(),errors=[];
  const session=await openReaderDocument(rangeSource(async()=>{throw Error('lost access');}),{
    ...f.deps,PDFDataRangeTransport:Transport,onRangeError:e=>errors.push(e.message),
    abortPendingRange:()=>errors.push('unexpected interruption')
  });
  f.options.range.requestDataRange(4,16);
  await tick();
  assert.deepEqual(errors,['lost access']);
  assert.equal(f.destroys,1);
  await session.close();
  assert.equal(f.destroys,1);
});
test('cancellation drops queued reads and ignores both late data and late rejections',async()=>{
  const f=fixture(),controller=new AbortController(),pending=[],errors=[];
  const session=await openReaderDocument(rangeSource(()=>new Promise((resolve,reject)=>pending.push({resolve,reject}))),{
    ...f.deps,PDFDataRangeTransport:Transport,signal:controller.signal,onRangeError:e=>errors.push(e)
  });
  const {range}=f.options;
  range.requestDataRange(4,23);
  await tick();
  controller.abort();
  pending[0].resolve(data());pending[1].reject(Error('late'));pending[2].resolve(data());
  range.requestDataRange(12,16);
  await tick();
  assert.equal(pending.length,3);
  assert.deepEqual(range.replies,[]);
  assert.deepEqual(errors,[]);
  await session.close();
  assert.equal(f.destroys,1);
});
