import test from 'node:test';
import assert from 'node:assert/strict';
import {listenForReadingSamples,readerForegroundPeriod} from '../src/reader/activity.mjs';

test('the painted Reader answers only for its visible top-level tab and invalidates the period on blur, hide or teardown',async()=>{
  const win=new EventTarget(),doc=new EventTarget(),abort=new AbortController();
  win.top=win;doc.defaultView=win;doc.visibilityState='visible';doc.hasFocus=()=>true;
  let listener;
  const runtime={id:'orna',onMessage:{addListener:fn=>listener=fn,removeListener:fn=>{assert.equal(listener,fn);listener=null;}}};
  const browser={runtime,tabs:{getCurrent:async()=>({id:7})}};
  const options={browser,doc,signal:abort.signal,accessId:'scope',record:{recordId:'book',createdAt:123}};
  const sample=(tabId=7,id='orna')=>{
    let result;
    listener?.({namespace:'orna-reader',type:'reading-sample',tabId},{id},value=>result=value);
    return result;
  };
  await listenForReadingSamples(options);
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
  await listenForReadingSamples(options);
  assert.equal(listener,null,'a late tab lookup must not revive an errored or closed document');
  win.top={};
  await listenForReadingSamples({...options,signal:new AbortController().signal});
  assert.equal(listener,null,'no subframes');
});

test('a stalled renderer cannot hold the alarm open or publish a late sample',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const pending=Promise.withResolvers();
  const sample=readerForegroundPeriod({sendMessage:()=>pending.promise},7,'a',{id:'book'});
  t.mock.timers.tick(2000);
  pending.resolve({tabId:7,accessId:'a',recordId:'book',createdAt:0,period:'too-late'});
  assert.equal(await sample,null);
});

test('an authenticated standalone MIME frame uses its browser-supplied tab id for foreground samples',async()=>{
 const win=new EventTarget(),doc=new EventTarget(),abort=new AbortController();
 win.top={};doc.defaultView=win;doc.visibilityState='visible';doc.hasFocus=()=>true;
 let listener,reply;
 const runtime={id:'orna',onMessage:{addListener:f=>listener=f,removeListener:()=>listener=null}};
 await listenForReadingSamples({browser:{runtime},doc,signal:abort.signal,accessId:'scope',record:{recordId:'book',createdAt:1},streamTabId:8});
 assert.ok(listener);
 listener({namespace:'orna-reader',type:'reading-sample',tabId:8},{id:'orna'},x=>reply=x);
 assert.equal(reply.tabId,8);
 abort.abort();assert.equal(listener,null);
});
