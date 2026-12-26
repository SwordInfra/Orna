import test from 'node:test';
import assert from 'node:assert/strict';
import {listenForReadingSamples,readerForegroundPeriod} from '../src/reader/activity.mjs';

test('a visible MIME Reader reports its tab before a click and invalidates the period on blur, hide or teardown',()=>{
  const win=new EventTarget(),doc=new EventTarget(),abort=new AbortController();
  win.top={};doc.defaultView=win;doc.visibilityState='visible';doc.hasFocus=()=>false;
  let listener;
  const runtime={id:'orna',onMessage:{addListener:fn=>listener=fn,removeListener:fn=>{assert.equal(listener,fn);listener=null;}}};
  const options={browser:{runtime},streamTabId:7,doc,signal:abort.signal,accessId:'scope',record:{recordId:'book',createdAt:123}};
  const sample=(tabId=7,id='orna')=>{
    let result;
    listener?.({namespace:'orna-reader',type:'reading-sample',tabId},{id},value=>result=value);
    return result;
  };
  listenForReadingSamples(options);
  const first=sample();
  assert.ok(first.period);
  assert.deepEqual(first,{period:first.period,accessId:'scope',recordId:'book',createdAt:123,tabId:7});
  assert.deepEqual(sample(),first);
  assert.equal(sample(9),undefined);
  assert.equal(sample(7,'foreign'),undefined);
  doc.visibilityState='hidden';doc.dispatchEvent(new Event('visibilitychange'));
  assert.equal(sample(),undefined);
  doc.visibilityState='visible';doc.dispatchEvent(new Event('visibilitychange'));
  const next=sample();
  assert.notEqual(next.period,first.period);
  win.dispatchEvent(new Event('blur'));
  assert.notEqual(sample().period,next.period);
  abort.abort();assert.equal(listener,null);
  listenForReadingSamples(options);
  assert.equal(listener,null,'a closed document cannot restart sampling');
});

test('a stalled renderer cannot hold the alarm open or publish a late sample',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const pending=Promise.withResolvers();
  const sample=readerForegroundPeriod({sendMessage:()=>pending.promise},7,'a',{id:'book'});
  t.mock.timers.tick(2000);
  pending.resolve({tabId:7,accessId:'a',recordId:'book',createdAt:0,period:'too-late'});
  assert.equal(await sample,null);
});

test('a page without a valid MIME tab cannot sample activity',()=>{
  const doc=new EventTarget();doc.defaultView=new EventTarget();
  doc.defaultView.top=doc.defaultView;
  const browser={runtime:{onMessage:{addListener:()=>assert.fail('unexpected sampling')}},tabs:{getCurrent:()=>assert.fail('unexpected tab lookup')}};
  for(const streamTabId of [undefined,null,-1,1.5]){
    listenForReadingSamples({browser,doc,streamTabId,signal:new AbortController().signal});
  }
});
