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

test('About uses one action and actual version across all update states, including failures and unsupported distribution',async()=>{
 const doc=new JSDOM('<header></header><dialog id="about-dialog"><div class="about-brand"></div><nav class="about-links"></nav></dialog>').window.document;
 let listener,finish,replyState={supported:true,checkedAt:1}, calls=[];
 const api={runtime:{getManifest:()=>({version:'1.1.0',key:'fixed',permissions:['nativeMessaging']}),sendMessage:async m=>{
  calls.push(m.type);
  if(m.type==='completion')return {ok:true};
  if(m.type==='check'||m.type==='install')return new Promise(r=>{finish=r;});
  return {ok:true,state:replyState};
 }},storage:{onChanged:{addListener:fn=>listener=fn}}};
 const {about}=installNativeUpdateUI(doc,api);
 const status=()=>about.dataset.state, set=s=>listener({ornaNativeUpdateState:{newValue:s}},'local');
 const visible=()=>[...about.querySelectorAll('button')].filter(b=>!b.hidden);
 assert.equal(about.previousElementSibling.className,'about-brand');
 assert.equal(about.querySelector('[data-current-version]').textContent,'1.1.0');
 await tick();assert.equal(status(),'current');assert.equal(visible().length,1);
 assert.equal(visible()[0].textContent,'检查更新');
 visible()[0].click();assert.equal(status(),'checking');assert.equal(visible().length,1);assert.equal(visible()[0].disabled,true);
 finish({ok:true,state:{supported:true,availableVersion:'1.2.0',checkedAt:2}});await tick();
 assert.equal(status(),'available');assert.equal(about.querySelector('[data-target-version]').textContent,'1.2.0');
 assert.equal(visible()[0].textContent,'立即更新');
 visible()[0].click();assert.equal(status(),'updating');assert.equal(visible()[0].disabled,true);
 finish({ok:false,state:{supported:true,availableVersion:'1.2.0',error:'install'}});await tick();
 assert.equal(status(),'install-error');assert.equal(visible()[0].textContent,'重新更新');
 set({supported:true,error:'check',availableVersion:'1.2.0'});
 assert.equal(status(),'check-error');assert.equal(visible()[0].textContent,'重新检查');
 set({supported:true,restarting:true,targetVersion:'1.2.0'});
 assert.equal(status(),'restarting');assert.equal(visible()[0].disabled,true);
 set({supported:false});assert.equal(status(),'unsupported');assert.equal(visible().length,0);
 assert.equal(about.hidden,false);
 assert.deepEqual(calls.filter(c=>c==='install'),['install']);
});
