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

test('dedicated CRX probe verifies production update channel, stable runtime identity and exact official page',async()=>{
 const x=fixture({version:'0.0.57'});
 x.api.runtime.id='a'.repeat(32);
 const manifest=x.api.runtime.getManifest;
 x.api.runtime.getManifest=()=>({...manifest(),permissions:['storage'],update_url:'https://assets.swordlab.dev/orna/crx/update.xml'});
 const request={type:'orna-crx-install-status'};
 assert.deepEqual(await verifyWebInstall(x.api,request,sender,{userAgent:'Edg/158'}),{ready:true,version:'0.0.57',browser:'edge',id:'a'.repeat(32),channel:'crx'});
 assert.deepEqual(await verifyWebInstall(x.api,request,sender,{userAgent:'Chrome/158'}),{ready:true,version:'0.0.57',browser:'chrome',id:'a'.repeat(32),channel:'crx'});
 assert.equal(x.calls(),0);
 assert.equal(await verifyWebInstall(x.api,request,{url:'https://evil.test/'},{userAgent:'Edg/158'}),null);
 assert.deepEqual(await verifyWebInstall(fixture().api,request,sender,{userAgent:'Edg/158'}),{ready:false});
 x.api.runtime.getManifest=()=>({...manifest(),permissions:['storage'],update_url:'https://elsewhere.test/update.xml'});
 assert.deepEqual(await verifyWebInstall(x.api,request,sender,{userAgent:'Edg/158'}),{ready:false});
});

test('only the official CRX install page can open the Orna library',async()=>{
 const x=fixture({version:'0.0.59'});
 x.api.runtime.id='a'.repeat(32);
 const manifest=x.api.runtime.getManifest;
 x.api.runtime.getManifest=()=>({...manifest(),permissions:['storage'],update_url:'https://assets.swordlab.dev/orna/crx/update.xml',options_page:'src/library.html'});
 let opened=0;
 x.api.runtime.openOptionsPage=async()=>{opened++;};
 const request={type:'orna-crx-open-library'};
 assert.deepEqual(await verifyWebInstall(x.api,request,sender,{userAgent:'Edg/158'}),{opened:true});
 assert.equal(opened,1);
 assert.equal(await verifyWebInstall(x.api,request,{url:'https://evil.test/'},{userAgent:'Edg/158'}),null);
 assert.equal(await verifyWebInstall(x.api,{...request,url:'https://evil.test/'},sender,{userAgent:'Edg/158'}),null);
 assert.equal(await verifyWebInstall(x.api,request,{...sender,origin:'https://evil.test'},{userAgent:'Edg/158'}),null);
 assert.equal(opened,1);
 x.api.runtime.getManifest=()=>({...manifest(),permissions:['storage'],update_url:'https://elsewhere.test/update.xml'});
 assert.deepEqual(await verifyWebInstall(x.api,request,sender,{userAgent:'Edg/158'}),{ready:false});
 assert.equal(opened,1);
 x.api.runtime.getManifest=()=>({...manifest(),permissions:['storage'],update_url:'https://assets.swordlab.dev/orna/crx/update.xml'});
 x.api.runtime.openOptionsPage=async()=>{throw Error('cannot open');};
 assert.deepEqual(await verifyWebInstall(x.api,request,sender,{userAgent:'Edg/158'}),{ready:false});
});
