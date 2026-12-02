import test from 'node:test';
import assert from 'node:assert/strict';
import {createUpdateResume,UPDATE_RESUME_KEY} from '../src/update-resume.mjs';

function fixture({popupFails=false,tabURL='chrome-extension://orna/src/library.html',popup=true}={}){
 const data={},calls=[];let version='1.1.0',now=100000;
 const api={runtime:{getManifest:()=>({version,key:'fixed'}),getURL:path=>'chrome-extension://orna/'+path},
 storage:{local:{get:async k=>({[k]:data[k]}),set:async v=>Object.assign(data,structuredClone(v)),remove:async k=>delete data[k]}},
 windows:{getLastFocused:async()=>({id:4})},
 tabs:{get:async id=>({id,windowId:4,url:tabURL}),query:async()=>[],update:async(id,options)=>calls.push(['update',id,options]),create:async options=>{calls.push(['create',options]);return {id:8};}},
 action:popup?{openPopup:async options=>{calls.push(['popup',options]);if(popupFails)throw Error('not supported');}}:{}};
 const resume=()=>createUpdateResume(api,{now:()=>now});
 return {data,calls,resume,api,version:v=>version=v,advance:ms=>now+=ms};
}
const popupSender={url:'chrome-extension://orna/src/popup.html'};
const librarySender={url:'chrome-extension://orna/src/library.html',tab:{id:7,windowId:4}};

test('only a user-started update reopens popup after the requested runtime version is active, exactly once',async()=>{
 const x=fixture();
 assert.equal(await x.resume().restore(),false);
 await x.resume().prepare('1.2.0',popupSender);
 assert.equal(await x.resume().restore(),false);
 assert.equal(await x.resume().claim(popupSender),null);
 x.version('1.1.9');
 assert.equal(await x.resume().restore(),false);
 x.version('1.2.0');
 const active=x.resume();
 assert.equal(await active.restore(),true);
 assert.deepEqual(x.calls,[['popup',{windowId:4}]]);
 assert.equal(await x.resume().restore(),false);
 assert.equal(await active.claim(librarySender),null);
 assert.equal(await active.claim(popupSender),'1.2.0');
 assert.equal(await x.resume().claim(popupSender),null);
});
test('library tab is restored in place and a changed tab is never overwritten',async()=>{
 const x=fixture();await x.resume().prepare('1.2.0',librarySender);x.version('1.2.0');
 await x.resume().restore();
 assert.deepEqual(x.calls,[['update',7,{url:librarySender.url,active:true}]]);
 const y=fixture({tabURL:'https://example.com'});await y.resume().prepare('1.2.0',librarySender);y.version('1.2.0');
 await y.resume().restore();
 assert.deepEqual(y.calls,[['create',{url:librarySender.url,windowId:4,active:true}]]);
});
test('popup rejection or missing API opens the library instead',async()=>{
 for(const options of [{popupFails:true},{popup:false}]){
  const x=fixture(options);await x.resume().prepare('1.2.0',popupSender);x.version('1.2.1');
  await x.resume().restore();
  assert.deepEqual(x.calls.at(-1),['create',{url:librarySender.url,windowId:4,active:true}]);
  assert.equal(await x.resume().claim({...librarySender,tab:{id:8,windowId:4}}),'1.2.1');
 }
});
test('failure clears intent; expired and unrelated updates never reopen pages',async()=>{
 const x=fixture();const pending=await x.resume().prepare('1.2.0',popupSender);await x.resume().cancel(pending);
 x.version('1.2.0');assert.equal(await x.resume().restore(),false);
 const y=fixture();await y.resume().prepare('1.2.0',popupSender);y.advance(31*60*1000);y.version('1.2.0');
 assert.equal(await y.resume().restore(),false);assert.equal(y.data[UPDATE_RESUME_KEY],undefined);
 assert.deepEqual(y.calls,[]);
});
