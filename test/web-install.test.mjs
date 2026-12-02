import test from 'node:test';
import assert from 'node:assert/strict';
import {registerWebInstall,verifyWebInstall,WEB_INSTALL_URL} from '../src/web-install.mjs';
function fixture({os='mac',version='0.0.53',installed='0.0.53',fail=false,key='fixed'}={}){
 let calls=0;
 const api={runtime:{getManifest:()=>({version,key,permissions:['nativeMessaging']}),getPlatformInfo:async()=>({os}),sendNativeMessage:async(name,message)=>{
  calls++;assert.equal(name,'dev.swordlab.orna');assert.equal(message.version,version);assert.equal(message.browser,'edge');
  if(fail)throw Error('missing host');return {version:installed};
 }},storage:{local:{get:async()=>({ornaNativeActivationProfile:'11111111-1111-4111-8111-111111111111'}),set:async()=>{}}}};
 return {api,calls:()=>calls};
}
const sender={url:WEB_INSTALL_URL,origin:'https://swordlab.dev'};
const request={type:'orna-install-status'};
test('only exact official install page may verify native activation; no account/records exposed',async()=>{
 const x=fixture();
 assert.deepEqual(await verifyWebInstall(x.api,request,sender,{userAgent:'Edg/150'}),{ready:true,version:'0.0.53',browser:'edge'});
 for(const bad of [{url:'https://evil.com/products/orna/download/'},{url:'https://swordlab.dev/account/'},{url:WEB_INSTALL_URL,origin:'https://evil.com'}]){
  assert.equal(await verifyWebInstall(x.api,request,bad),null);
 }
 assert.equal(await verifyWebInstall(x.api,{type:'installUpdate'},sender),null);assert.equal(x.calls(),1);
});
test('unsupported platform, missing host or mismatched native files never verify',async()=>{
 for(const options of [{os:'win'},{key:''},{fail:true},{installed:'0.0.54'}]){
  const x=fixture(options);assert.equal((await verifyWebInstall(x.api,request,sender,{userAgent:'Edg/150'}))?.ready,false);
 }
});

test('registration safely skips runtimes without external messaging or manifest support',()=>{
 for(const api of [{runtime:{}},{runtime:{onMessageExternal:{addListener:()=>assert.fail('unexpected listener')}}},{runtime:{getManifest:()=>({}),onMessageExternal:{addListener:()=>assert.fail('store listener')}}}]){
  assert.doesNotThrow(()=>registerWebInstall(api));
 }
});
test('direct distribution registers exactly one restricted external status listener',async()=>{
 const {api}=fixture();
 const getManifest=api.runtime.getManifest;
 api.runtime.getManifest=()=>({...getManifest(),externally_connectable:{matches:[WEB_INSTALL_URL+'*']}});
 let listener;
 api.runtime.onMessageExternal={addListener:fn=>{assert.equal(listener,undefined);listener=fn;}};
 registerWebInstall(api);
 assert.equal(typeof listener,'function');
 const result=await new Promise(resolve=>assert.equal(listener(request,{url:'https://example.com/'},resolve),true));
 assert.deepEqual(result,{ready:false});
});

test('browser-only verification reports the running direct distribution without contacting a native host',async()=>{
 const x=fixture({version:'0.0.55',fail:true});
 const request={type:'orna-browser-install-status'};
 assert.deepEqual(await verifyWebInstall(x.api,request,sender,{userAgent:'Edg/158'}),{ready:true,version:'0.0.55',browser:'edge'});
 assert.deepEqual(await verifyWebInstall(x.api,request,sender,{userAgent:'Chrome/158'}),{ready:true,version:'0.0.55',browser:'chrome'});
 assert.equal(x.calls(),0);
 assert.equal(await verifyWebInstall(x.api,{...request,extra:true},sender,{userAgent:'Edg/158'}),null);
 assert.equal(await verifyWebInstall(x.api,request,{...sender,url:'https://evil.example/'},{userAgent:'Edg/158'}),null);
 for(const options of [{os:'win'},{key:''}]){
  const y=fixture(options);
  assert.deepEqual(await verifyWebInstall(y.api,request,sender,{userAgent:'Edg/158'}),{ready:false});
  assert.equal(y.calls(),0);
 }
});

test('browser-owned installation verification binds the running instance to its website receipt',async()=>{
 const x=fixture({version:'0.0.56',fail:true}),token='00000000-0000-4000-8000-000000000000';
 const record={schema:1,token,release:{kind:'extension',version:'0.0.56',sha256:'a'.repeat(64),size:123}};
 x.api.runtime.getURL=path=>'chrome-extension://test/'+path;
 const options={userAgent:'Edg/158',fetcher:async()=>Response.json(record)};
 const request={type:'orna-browser-install-status',token};
 assert.deepEqual(await verifyWebInstall(x.api,request,sender,options),{ready:true,version:'0.0.56',browser:'edge'});
 assert.deepEqual(await verifyWebInstall(x.api,{...request,token:'10000000-0000-4000-8000-000000000000'},sender,options),{ready:false});
 assert.equal(x.calls(),0);
});
