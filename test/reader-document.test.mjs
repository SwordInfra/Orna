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
