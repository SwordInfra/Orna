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

test('native host maintenance is invisible in both interfaces',async()=>{
 const doc=new JSDOM('<header></header><dialog id="about-dialog"></dialog>').window.document;
 const messages=[];
 const api={runtime:{getManifest:()=>({key:'fixed',permissions:['nativeMessaging']}),sendMessage:async message=>{
  messages.push(message);
  return {ok:true,state:{supported:true,hostVersion:'1.2.4',availableHostVersion:'1.2.5'}};
 }},storage:{onChanged:{addListener:()=>{}}}};
 const {banner,about}=installNativeUpdateUI(doc,api);
 await tick();
 assert.equal(banner.hidden,true);
 assert.equal(about.querySelector('.native-host-update'),null);
 assert.equal(about.querySelector('[data-host-install]'),null);
 assert.doesNotMatch(about.textContent,/Native Host/);
 assert.ok(messages.every(m=>m.type!=='installHost'));
});

test('new runtime displays a temporary success toast with its actual version, not the downloaded version',async()=>{
 const doc=new JSDOM('<header></header><dialog id="about-dialog"></dialog>').window.document;
 const shown=[],messages=[];
 const api={runtime:{getManifest:()=>({version:'1.2.1',key:'fixed',permissions:['nativeMessaging']}),sendMessage:async message=>{
  messages.push(message);
  if(message.type==='completion')return {ok:true,version:'1.2.1'};
  return {ok:true,state:{supported:true}};
 }},storage:{onChanged:{addListener:()=>{}}}};
 installNativeUpdateUI(doc,api,{toast:{success:(...args)=>shown.push(args)}});
 await tick();
 assert.deepEqual(shown,[['已成功更新至 Orna 1.2.1',5000]]);
 assert.ok(messages.every(m=>m.type!=='install'));
});
test('download completion shows restarting, not premature success',async()=>{
 const doc=new JSDOM('<header></header><dialog id="about-dialog"></dialog>').window.document;
 const shown=[];
 const api={runtime:{getManifest:()=>({version:'1.1.0',key:'fixed',permissions:['nativeMessaging']}),sendMessage:async message=>
  message.type==='completion'?{ok:true,version:null}:{ok:true,state:{supported:true,restarting:true}}
 },storage:{onChanged:{addListener:()=>{}}}};
 const {banner}=installNativeUpdateUI(doc,api,{toast:{success:(...args)=>shown.push(args)}});
 await tick();
 assert.equal(banner.hidden,false);
 assert.equal(banner.querySelector('[data-status]').textContent,'正在重新启动 Orna…');
 assert.equal(banner.querySelector('[data-install]').hidden,true);
 assert.deepEqual(shown,[]);
});
