import test from 'node:test';
import assert from 'node:assert/strict';
import {createSafariProgressWriter} from '../src/browser/safari-persistence.mjs';
import {fixtureStorage} from './record-storage-fixture.mjs';
import {readingUrl} from '../src/native-progress.mjs';

const url='https://example.test/book.pdf';
const progress={version:2,page:8,updatedAt:100};
function setup(){
  const data={books:[{id:'a',url,kind:'pdf',tracked:true,progress,nativeProgressRestore:'pending',nativeProgressRestoreSource:'import'}]};
  const tab={id:7,windowId:2,url:url+'#page=8',active:true,status:'complete'};
  const sender={id:'extension',frameId:0,url:tab.url,tab:{...tab}};
  const changed=[];
  const api={runtime:{id:'extension'},storage:{local:fixtureStorage(data)},tabs:{get:async()=>({...tab})}};
  const writer=createSafariProgressWriter(api,{now:()=>200,onChanged:(before,after)=>changed.push([before,after])});
  const msg={type:'confirm-page',bookId:'a',page:3,pageCount:17,expectedRevision:100,expectedPage:8};
  return {data,tab,sender,writer,msg,changed};
}
test('confirmed backwards reading uses shared v2 record and resume contract',async()=>{
  const {data,sender,writer,msg,changed}=setup();
  const result=await writer.confirm(msg,sender);
  assert.deepEqual(result.progress,{version:2,page:3,updatedAt:200});
  assert.deepEqual(data.books[0].progress,result.progress);
  assert.equal(data.books[0].nativeProgressRestore,undefined);
  assert.equal(readingUrl(data.books[0]),url+'#page=3');
  assert.equal(changed.length,1);
  assert.equal(changed[0][0][0].progress.page,8);
  assert.equal(changed[0][1][0].progress.page,3);
  assert.equal((await writer.confirm({...msg,page:3,expectedRevision:200,expectedPage:3},sender)).progress.updatedAt,200);
  assert.equal(changed.length,1);
});
test('stale revision, malformed page, non-confirmed sample and wrong sender are rejected',async()=>{
  const {data,sender,writer,msg,changed}=setup();
  for(const patch of [{expectedRevision:null},{expectedPage:9},{page:0},{page:18},{page:2.5},{pageCount:0},{type:'estimated-page'}]){
    await assert.rejects(writer.confirm({...msg,...patch},sender));
  }
  for(const patch of [{id:'foreign'},{frameId:1},{url:'https://other.test/book.pdf'},{tab:undefined}]){
    await assert.rejects(writer.confirm(msg,{...sender,...patch}));
  }
  assert.deepEqual(data.books[0].progress,progress);
  assert.equal(changed.length,0);
});
test('closed, changed, unselected or untracked documents cannot write',async()=>{
  for(const change of ['url','active','pending','removed','web']){
    const {data,tab,sender,writer,msg,changed}=setup();
    if(change==='url')tab.url='https://example.test/other.pdf';
    if(change==='active')tab.active=false;
    if(change==='pending')tab.pendingUrl='https://example.test/other.pdf';
    if(change==='removed')data.books=[];
    if(change==='web')data.books[0].kind='web';
    await assert.rejects(writer.confirm(msg,sender));
    assert.equal(changed.length,0);
  }
});
test('initial page requires a null revision and null page baseline',async()=>{
  const {data,sender,writer,msg}=setup();
  delete data.books[0].progress;
  await assert.rejects(writer.confirm(msg,sender));
  const result=await writer.confirm({...msg,expectedRevision:null,expectedPage:null,page:1},sender);
  assert.deepEqual(result.progress,{version:2,page:1,updatedAt:200});
});

test('background accepts confirmed Safari pages only and Continue Reading reuses the saved fragment',async()=>{
  const {data,tab,sender,msg}=setup();
  const event=()=>({listeners:[],addListener(fn){this.listeners.push(fn);}});
  const oldNavigator=Object.getOwnPropertyDescriptor(globalThis,'navigator');
  const oldChrome=globalThis.chrome;
  const opened=[],session={};
  let present=true;
  const api={
    storage:{local:fixtureStorage(data),session:{get:async k=>({[k]:session[k]}),set:async v=>Object.assign(session,v),remove:async k=>delete session[k]}},
    runtime:{id:'extension',getURL:p=>'safari-web-extension://extension/'+p,onMessage:event(),onInstalled:event(),onStartup:event()},
    permissions:{onAdded:event(),contains:async()=>false},
    alarms:{onAlarm:event(),create:async()=>{}},
    tabs:{onUpdated:event(),onActivated:event(),onRemoved:event(),get:async()=>{if(!present)throw Error('closed');return {...tab};},
      query:async()=>present?[tab]:[],create:async details=>{opened.push(details);}}
  };
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{userAgent:'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.3.1 Safari/605.1.15'}});
  globalThis.chrome=api;
  try{
    await import('../src/background.js?safari-confirmed-progress');
    const send=(message,from={})=>new Promise((resolve,reject)=>{
      if(!api.runtime.onMessage.listeners.some(fn=>fn(message,from,resolve)))reject(Error('No handler'));
    });
    assert.equal((await send({namespace:'orna-safari-progress',...msg,type:'estimated-page'},sender)).ok,false);
    const saved=await send({namespace:'orna-safari-progress',...msg},sender);
    assert.equal(saved.ok,true);assert.equal(saved.progress.page,3);
    assert.equal(data.books[0].progress.page,3);
    assert.equal((await send({namespace:'orna-safari-progress',...msg},sender)).ok,false);
    const sessionId='session-1234567890123456';
    const auto={namespace:'orna-safari-progress',bookId:'a',pageCount:17,expectedRevision:saved.progress.updatedAt,expectedPage:3,sessionId};
    assert.equal((await send({...auto,type:'auto-page',page:5},sender)).ok,false);
    assert.equal((await send({...auto,type:'enable-auto',page:15,checkpoints:[{page:3,y:1965},{page:15,y:13600}]},sender)).ok,true);
    const captured=await send({...auto,type:'auto-page',page:5},sender);
    assert.equal(captured.ok,true);
    assert.equal(data.books[0].progress.page,5);
    // A subsequent worker callback with the old revision cannot overwrite.
    assert.equal((await send({...auto,type:'auto-page',page:6},sender)).ok,false);
    present=false;
    const result=await send({namespace:'weblibrary',type:'open-record',bookId:'a'});
    assert.equal(result.ok,true);
    assert.deepEqual(opened,[{url:url+'#page=5'}]);
  }finally{
    if(oldNavigator)Object.defineProperty(globalThis,'navigator',oldNavigator);else delete globalThis.navigator;
    globalThis.chrome=oldChrome;
  }
});
