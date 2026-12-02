import test from 'node:test';
import assert from 'node:assert/strict';
import {createNativeUpdateController,UPDATE_STATE_KEY} from '../src/native-update.mjs';
function fixture({direct=true,os='mac',failInstall=false}={}){
 const data={},calls=[];let now=1000000,activated=0,available='1.2.0';
 const browser={runtime:{getManifest:()=>({version:'1.1.0',...(direct?{key:'fixed',permissions:['nativeMessaging']}:{})}),getPlatformInfo:async()=>({os})},storage:{local:{get:async k=>({[k]:data[k]}),set:async v=>Object.assign(data,v)}}};
 const controller=createNativeUpdateController(browser,{now:()=>now,request:async message=>{
  calls.push(message);
  if(message.command==='checkUpdate')return {protocolVersion:'1',installedVersion:'1.1.0',availableVersion:available};
  if(failInstall)throw Error('failed');
  return {protocolVersion:'1',installedVersion:message.targetVersion};
 },activate:()=>{activated++;}});
 return {controller,data,calls,advance:ms=>now+=ms,activated:()=>activated,setAvailable:v=>available=v};
}
test('read-only periodic checks are throttled and dismissal applies only to that version',async()=>{
 const x=fixture();
 assert.equal((await x.controller.check()).availableVersion,'1.2.0');
 await x.controller.check();assert.equal(x.calls.length,1);
 await x.controller.dismiss('1.2.0');
 assert.equal((await x.controller.status()).dismissedVersion,'1.2.0');
 x.advance(1800001);x.setAvailable('1.3.0');
 assert.equal((await x.controller.check()).availableVersion,'1.3.0');
 assert.ok(x.calls.every(m=>m.command==='checkUpdate'));
 assert.equal(x.activated(),0);
});
test('explicit installation must match the offered version, and only success schedules activation',async()=>{
 const x=fixture();await x.controller.check();
 await assert.rejects(x.controller.install('1.3.0'));assert.equal(x.calls.length,1);
 await x.controller.install('1.2.0');
 assert.deepEqual(x.calls[1],{command:'installUpdate',targetVersion:'1.2.0'});
 assert.equal(x.activated(),1);
});
test('failure is retryable without activation; unsupported builds never contact a host',async()=>{
 const x=fixture({failInstall:true});await x.controller.check();await assert.rejects(x.controller.install('1.2.0'));
 assert.equal((await x.controller.status()).availableVersion,'1.2.0');assert.equal(x.activated(),0);
 for(const opts of [{direct:false},{os:'win'}]){
  const y=fixture(opts);assert.equal((await y.controller.check()).supported,false);assert.equal(y.calls.length,0);
 }
});


test('background host maintenance is silent, version-bound and confirms a fresh connection',async()=>{
 const data={},calls=[];let activated=0,hostVersion='1.2.4',now=1000000;
 const browser={runtime:{getManifest:()=>({version:'1.1.0',key:'fixed',permissions:['nativeMessaging']}),getPlatformInfo:async()=>({os:'mac'})},storage:{local:{get:async k=>({[k]:data[k]}),set:async v=>Object.assign(data,v)}}};
 const controller=createNativeUpdateController(browser,{now:()=>now,request:async message=>{
  calls.push(message);
  if(message.command==='checkUpdate')return {protocolVersion:'1',installedVersion:'1.1.0',availableVersion:'1.2.0'};
  if(message.command==='checkHostUpdate')return {protocolVersion:'1',installedVersion:hostVersion,availableVersion:'1.2.5'};
  assert.equal(message.command,'installHostUpdate');
  hostVersion=message.targetVersion;return {protocolVersion:'1',installedVersion:hostVersion};
 },activate:()=>activated++});
 await controller.check();
 assert.deepEqual(calls,[{command:'checkUpdate'}]);
 const before=await controller.status();
 await Promise.all([controller.maintainHost(),controller.maintainHost()]);
 assert.deepEqual(calls.slice(1),[{command:'checkHostUpdate'},{command:'installHostUpdate',targetVersion:'1.2.5'},{command:'checkHostUpdate'}]);
 assert.deepEqual(await controller.status(),before);
 assert.equal(activated,0);
 await controller.maintainHost();assert.equal(calls.length,4);
 now+=1800001;await controller.maintainHost();assert.equal(calls.length,5);
});

test('silent host failure never suppresses extension availability; retries on next interval',async()=>{
 const data={},calls=[];let now=1000000;
 const browser={runtime:{getManifest:()=>({version:'1.1.0',key:'fixed',permissions:['nativeMessaging']}),getPlatformInfo:async()=>({os:'mac'})},storage:{local:{get:async k=>({[k]:data[k]}),set:async v=>Object.assign(data,v)}}};
 const controller=createNativeUpdateController(browser,{now:()=>now,request:async message=>{
  calls.push(message.command);
  if(message.command==='checkHostUpdate')return {protocolVersion:'1',installedVersion:'1.2.4',availableVersion:'1.2.5'};
  if(message.command==='installHostUpdate')throw Error('offline');
  return {protocolVersion:'1',installedVersion:'1.1.0',availableVersion:'1.2.0'};
 }});
 await controller.maintainHost();
 assert.equal((await controller.check()).availableVersion,'1.2.0');
 assert.equal((await controller.status()).error,undefined);
 await controller.maintainHost();assert.equal(calls.filter(c=>c==='installHostUpdate').length,1);
 now+=1800001;await controller.maintainHost();assert.equal(calls.filter(c=>c==='installHostUpdate').length,2);
});

test('approved update persists the restore intent before native replacement and clears it on failure',async()=>{
 for(const fail of [false,true]){
  const data={},calls=[],sender={url:'chrome-extension://orna/src/popup.html'};
  const browser={runtime:{getManifest:()=>({version:'1.1.0',key:'fixed',permissions:['nativeMessaging']}),getPlatformInfo:async()=>({os:'mac'})},storage:{local:{get:async k=>({[k]:data[k]}),set:async v=>Object.assign(data,v)}}};
  const pending={target:'1.2.0'};
  const controller=createNativeUpdateController(browser,{
   resume:{prepare:async(version,source)=>{assert.equal(version,pending.target);assert.equal(source,sender);calls.push('prepare');return pending;},
    cancel:async value=>{assert.equal(value,pending);calls.push('cancel');}},
   request:async message=>{
    if(message.command==='checkUpdate')return {protocolVersion:'1',installedVersion:'1.1.0',availableVersion:pending.target};
    calls.push('replace');if(fail)throw Error('offline');
    return {protocolVersion:'1',installedVersion:pending.target};
   },activate:()=>calls.push('reload')});
  await controller.check();assert.deepEqual(calls,[]);
  if(fail){await assert.rejects(controller.install(pending.target,sender));assert.deepEqual(calls,['prepare','replace','cancel']);}
  else{const state=await controller.install(pending.target,sender);assert.equal(state.restarting,true);assert.deepEqual(calls,['prepare','replace','reload']);}
 }
});
