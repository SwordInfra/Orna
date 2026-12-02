import test from 'node:test';
import assert from 'node:assert/strict';
import {createSafariAutoCapture} from '../src/browser/safari-auto.mjs';
import {createSafariProgressWriter} from '../src/browser/safari-persistence.mjs';
import {fixtureStorage} from './record-storage-fixture.mjs';

test('automatic capture requires matching separated checkpoints and fresh outer scrolling',()=>{
  const c=createSafariAutoCapture(17);
  assert.equal(c.checkpoint(3,{page:3,y:1965}),false);
  assert.equal(c.checkpoint(4,{page:3,y:1965}),false);
  assert.equal(c.checkpoint(3,{page:3,y:1965}),false);
  assert.equal(c.checkpoint(15,{page:15,y:13600}),true);
  assert.equal(c.enable({page:15,y:13600}),true);
  assert.equal(c.observe({page:15,y:13600}),null);
  assert.equal(c.observe({page:14,y:13600}),null);
  assert.equal(c.observe({page:14,y:12600}),14);
  assert.equal(c.observe({page:14,y:12500}),14);
  c.saved(14);
  assert.equal(c.observe({page:14,y:12400}),null);
  assert.equal(c.observe({page:13,y:11600}),13);
  c.reset();
  assert.equal(c.observe({page:12,y:10600}),null);
});
test('mismatch resets calibration and tiny documents cannot silently enable auto',()=>{
  const c=createSafariAutoCapture(17);
  c.checkpoint(2,{page:2,y:1000});
  assert.equal(c.checkpoint(12,{page:11,y:10000}),false);
  assert.equal(c.checkpoint(12,{page:12,y:11000}),false);
  assert.equal(c.enable({page:12,y:11000}),false);
  const one=createSafariAutoCapture(1);
  assert.equal(one.checkpoint(1,{page:1,y:0}),false);
});
function setup(){
  const url='https://example.test/book.pdf',data={books:[{id:'a',url,kind:'pdf',tracked:true,progress:{version:2,page:8,updatedAt:100}}]},session={};
  const tab={id:7,url,active:true,status:'complete',windowId:1},sender={id:'extension',frameId:0,url,tab:{...tab},documentId:'doc'};
  let scope='a',changes=0;
  const api={runtime:{id:'extension'},storage:{local:fixtureStorage(data),session:{get:async k=>({[k]:structuredClone(session[k])}),set:async v=>Object.assign(session,structuredClone(v)),remove:async k=>delete session[k]}},tabs:{get:async()=>({...tab})}};
  const writer=()=>createSafariProgressWriter(api,{now:()=>200,getScope:async()=>scope,onChanged:()=>changes++});
  const base={bookId:'a',pageCount:17,expectedRevision:100,expectedPage:8,sessionId:'session-1234567890123456'};
  const enable={...base,type:'enable-auto',page:15,checkpoints:[{page:3,y:1965},{page:15,y:13600}]};
  const sample={...base,type:'auto-page',page:14};
  return {data,session,tab,sender,writer,enable,sample,scope:v=>{scope=v;},changes:()=>changes};
}
test('auto requires scoped session authorization, revision CAS, and changed page; worker restart retains authorization',async()=>{
  const s=setup(),w=s.writer();
  await assert.rejects(w.confirm(s.sample,s.sender));
  await w.confirm(s.enable,s.sender);
  assert.equal(s.changes(),0);
  await assert.rejects(w.confirm({...s.sample,sessionId:'different-1234567890123456'},s.sender));
  await assert.rejects(w.confirm(s.sample,{...s.sender,documentId:'other'}));
  const result=await s.writer().confirm(s.sample,s.sender);
  assert.equal(result.progress.page,14);assert.equal(s.changes(),1);
  await assert.rejects(w.confirm({...s.sample,page:13},s.sender));
  s.scope('b');
  await assert.rejects(w.confirm({...s.sample,page:13,expectedRevision:200,expectedPage:14},s.sender));
  assert.equal(s.data.books[0].progress.page,14);
});
test('invalid checkpoint and revoked session cannot write; duplicate pages do not advance progress',async()=>{
  const s=setup(),w=s.writer();
  await assert.rejects(w.confirm({...s.enable,checkpoints:[{page:15,y:13600},{page:15,y:13600}]},s.sender));
  await w.confirm(s.enable,s.sender);
  await w.confirm({...s.sample,page:8},s.sender);
  assert.equal(s.changes(),0);
  await w.revoke(7);
  await assert.rejects(w.confirm(s.sample,s.sender));
});
