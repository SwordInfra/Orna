import test from 'node:test';
import assert from 'node:assert/strict';
import {registerWebInstall,verifyWebInstall,WEB_INSTALL_URL} from '../src/web-install.mjs';
const sender={url:WEB_INSTALL_URL,origin:'https://swordlab.dev'};
const status={type:'orna-crx-install-status'},open={type:'orna-crx-open-library'};
function fixture({os='mac',key='fixed',url='https://assets.swordlab.dev/orna/crx/update.xml',id='a'.repeat(32),permissions=['storage']}={}){
 let opened=0;
 return {api:{runtime:{id,getManifest:()=>({version:'0.0.60',key,update_url:url,permissions}),getPlatformInfo:async()=>({os}),openOptionsPage:async()=>{opened++;}}},opened:()=>opened};
}
test('web installation verifies signed CRX on Windows and macOS without native host',async()=>{
 for(const os of ['mac','win'])for(const [ua,browser] of [['Edg/158','edge'],['Chrome/158','chrome']]){
  const x=fixture({os});
  assert.deepEqual(await verifyWebInstall(x.api,status,sender,{userAgent:ua}),{ready:true,version:'0.0.60',browser,id:'a'.repeat(32),channel:'crx'});
  assert.deepEqual(await verifyWebInstall(x.api,open,sender,{userAgent:ua}),{opened:true});assert.equal(x.opened(),1);
 }
});
test('reject obsolete protocols, extra fields, and non-official senders',async()=>{
 const x=fixture(),options={userAgent:'Edg/158'};
 for(const message of [{type:'orna-install-status'},{type:'orna-browser-install-status'},{...open,extra:true}])assert.equal(await verifyWebInstall(x.api,message,sender,options),null);
 for(const bad of [{url:'https://evil.example/'},{url:'https://swordlab.dev/account/'},{...sender,url:WEB_INSTALL_URL+'#macos-install'},{...sender,origin:'https://evil.example'}])for(const message of [status,open])assert.equal(await verifyWebInstall(x.api,message,bad,options),null);
 assert.equal(x.opened(),0);
});
test('reject invalid distribution, platform, browser and native messaging permission',async()=>{
 for(const config of [{os:'linux'},{key:''},{url:'https://evil.example/update.xml'},{id:'invalid'},{permissions:['nativeMessaging']}]){
  const x=fixture(config);
  for(const message of [status,open])assert.deepEqual(await verifyWebInstall(x.api,message,sender,{userAgent:'Edg/158'}),{ready:false});
  assert.equal(x.opened(),0);
 }
 assert.deepEqual(await verifyWebInstall(fixture().api,status,sender,{userAgent:'Safari/158'}),{ready:false});
 const x=fixture();x.api.runtime.openOptionsPage=async()=>{throw Error('cannot open');};
 assert.deepEqual(await verifyWebInstall(x.api,open,sender,{userAgent:'Edg/158'}),{ready:false});
});
test('register only with external messaging manifest; reject unauthorized sender',async()=>{
 for(const api of [{runtime:{}},{runtime:{getManifest:()=>({}),onMessageExternal:{addListener:()=>assert.fail('unexpected listener')}}}])assert.doesNotThrow(()=>registerWebInstall(api));
 const {api}=fixture();const getManifest=api.runtime.getManifest;
 api.runtime.getManifest=()=>({...getManifest(),externally_connectable:{matches:[WEB_INSTALL_URL+'*']}});
 let listener;api.runtime.onMessageExternal={addListener:fn=>{assert.equal(listener,undefined);listener=fn;}};
 registerWebInstall(api);assert.equal(typeof listener,'function');
 assert.deepEqual(await new Promise(resolve=>assert.equal(listener(status,{url:'https://example.com/'},resolve),true)),{ready:false});
});


test('official site opens only the fixed Software Update route',async()=>{
 const x=fixture(),calls=[];
 x.api.runtime.getURL=path=>'chrome-extension://'+x.api.runtime.id+'/'+path;
 x.api.tabs={create:async options=>calls.push(options)};
 const message={type:'orna-crx-open-update'},options={userAgent:'Edg/158'};
 assert.deepEqual(await verifyWebInstall(x.api,message,sender,options),{opened:true});
 assert.deepEqual(calls,[{url:x.api.runtime.getURL('src/library.html#settings-update'),active:true}]);
 for(const bad of [{...sender,url:'https://evil.example/'},{...sender,url:WEB_INSTALL_URL+'#other'}])
  assert.equal(await verifyWebInstall(x.api,message,bad,options),null);
 assert.equal(await verifyWebInstall(x.api,{...message,url:'https://evil.example/'},sender,options),null);
 x.api.tabs.create=async()=>{throw Error('failed');};
 assert.deepEqual(await verifyWebInstall(x.api,message,sender,options),{ready:false});
});
