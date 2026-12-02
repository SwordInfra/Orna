import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {installNativeUpdateUI} from '../src/native-update-ui.mjs';
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
test('banner and About only install on explicit click; dismissal preserves About action',async()=>{
 const doc=new JSDOM('<header></header><dialog id="about-dialog"></dialog>').window.document;
 const messages=[];let listener;let state={supported:true,availableVersion:'1.2.0'};
 const api={runtime:{getManifest:()=>({key:'fixed',permissions:['nativeMessaging']}),sendMessage:async message=>{
  messages.push(message);
  if(message.type==='dismiss')state={...state,dismissedVersion:message.version};
  return {ok:true,state};
 }},storage:{onChanged:{addListener:fn=>listener=fn}}};
 const {banner,about}=installNativeUpdateUI(doc,api);
 await tick();
 assert.equal(banner.hidden,false);
 assert.ok(messages.every(m=>m.type!=='install'));
 banner.querySelector('[data-dismiss]').click();await tick();
 assert.equal(banner.hidden,true);assert.equal(about.querySelector('[data-install]').hidden,false);
 about.querySelector('[data-install]').click();await tick();
 assert.deepEqual(messages.filter(m=>m.type==='install'),[{namespace:'orna-native-update',type:'install',version:'1.2.0'}]);
 assert.ok(listener);
});
test('unsupported builds never display an update banner',()=>{
 const doc=new JSDOM('<header></header><dialog id="about-dialog"></dialog>').window.document;
 assert.equal(installNativeUpdateUI(doc,{runtime:{getManifest:()=>({})}}),null);
 assert.equal(doc.querySelector('.native-update-banner'),null);
});

test('native host update is a separate explicit About action',async()=>{
 const doc=new JSDOM('<header></header><dialog id="about-dialog"></dialog>').window.document;
 const messages=[];
 const api={runtime:{getManifest:()=>({key:'fixed',permissions:['nativeMessaging']}),sendMessage:async message=>{
  messages.push(message);
  return {ok:true,state:{supported:true,hostVersion:'1.2.4',availableHostVersion:'1.2.5'}};
 }},storage:{onChanged:{addListener:()=>{}}}};
 const {banner,about}=installNativeUpdateUI(doc,api);
 await tick();
 assert.equal(banner.hidden,true);
 assert.equal(about.querySelector('.native-host-update').hidden,false);
 assert.equal(about.querySelector('[data-host-install]').hidden,false);
 assert.ok(messages.every(m=>m.type!=='installHost'));
 about.querySelector('[data-host-install]').click();await tick();
 assert.deepEqual(messages.filter(m=>m.type==='installHost'),[{namespace:'orna-native-update',type:'installHost',version:'1.2.5'}]);
});
