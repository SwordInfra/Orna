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

test('host update is separately offered and explicitly approved without reloading extension',async()=>{
 const data={},calls=[];let activated=0,hostVersion='1.2.4';
 const browser={runtime:{getManifest:()=>({version:'1.1.0',key:'fixed',permissions:['nativeMessaging']}),getPlatformInfo:async()=>({os:'mac'})},storage:{local:{get:async k=>({[k]:data[k]}),set:async v=>Object.assign(data,v)}}};
 const controller=createNativeUpdateController(browser,{request:async message=>{
  calls.push(message);
  if(message.command==='checkUpdate')return {protocolVersion:'1',installedVersion:'1.1.0',hostVersion,availableHostVersion:'1.2.5'};
  hostVersion=message.targetVersion;return {protocolVersion:'1',installedVersion:hostVersion};
 },activate:()=>activated++});
 const state=await controller.check();
 assert.equal(state.hostVersion,'1.2.4');assert.equal(state.availableHostVersion,'1.2.5');
 await assert.rejects(controller.installHost('1.2.6'));
 assert.equal(calls.length,1);
 const result=await controller.installHost('1.2.5');
 assert.deepEqual(calls[1],{command:'installHostUpdate',targetVersion:'1.2.5'});
 assert.equal(result.hostVersion,'1.2.5');assert.equal(result.availableHostVersion,undefined);
 assert.equal(activated,0);
});
