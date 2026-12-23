import test from 'node:test';
import assert from 'node:assert/strict';
import {registerWebInstall,verifyWebInstall,WEB_INSTALL_URL} from '../src/web-install.mjs';
const sender={url:WEB_INSTALL_URL,origin:'https://swordlab.dev',frameId:0,tab:{id:42,url:WEB_INSTALL_URL}};
const status={type:'orna-crx-install-status'},open={type:'orna-crx-open-library'};
function fixture({os='mac',key='fixed',url='https://assets.swordlab.dev/orna/crx/update.xml',id='a'.repeat(32),permissions=['storage']}={}){
 const navigations=[];
 const api={runtime:{id,getManifest:()=>({version:'0.0.60',key,update_url:url,permissions}),getPlatformInfo:async()=>({os}),getURL:path=>'chrome-extension://'+id+'/'+path,openOptionsPage:async()=>navigations.push(['openOptionsPage'])},tabs:{create:async props=>navigations.push(['create',props]),get:async tabId=>({id:tabId,url:WEB_INSTALL_URL}),update:async(id,props)=>navigations.push([id,props])}};
 return {api,navigations,opened:()=>navigations.length};
}
test('web installation verifies signed CRX on Windows and macOS without native host',async()=>{
 for(const os of ['mac','win'])for(const [ua,browser] of [['Edg/158','edge'],['Chrome/158','chrome']]){
  const x=fixture({os});
  assert.deepEqual(await verifyWebInstall(x.api,status,sender,{userAgent:ua}),{ready:true,version:'0.0.60',browser,id:'a'.repeat(32),channel:'crx'});
  assert.deepEqual(await verifyWebInstall(x.api,open,sender,{userAgent:ua}),{opened:true});assert.deepEqual(x.navigations,[[42,{url:x.api.runtime.getURL('src/library.html')}]]);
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
 const x=fixture();x.api.tabs.update=async()=>{throw Error('cannot open');};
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
 const x=fixture();
 const message={type:'orna-crx-open-update'},options={userAgent:'Edg/158'};
 assert.deepEqual(await verifyWebInstall(x.api,message,sender,options),{opened:true});
 assert.deepEqual(x.navigations,[[42,{url:x.api.runtime.getURL('src/library.html#settings-update')}]]);
 for(const bad of [{...sender,url:'https://evil.example/'},{...sender,url:WEB_INSTALL_URL+'#other'}])
  assert.equal(await verifyWebInstall(x.api,message,bad,options),null);
 assert.equal(await verifyWebInstall(x.api,{...message,url:'https://evil.example/'},sender,options),null);
 x.api.tabs.update=async()=>{throw Error('failed');};
 assert.deepEqual(await verifyWebInstall(x.api,message,sender,options),{ready:false});
});

test('only navigate the originating top-level install tab, not a missing or repurposed tab',async()=>{
 const options={userAgent:'Chrome/158'};
 for(const message of [open,{type:'orna-crx-open-update'}]){
  for(const source of [{...sender,tab:undefined},{...sender,frameId:1},{...sender,tab:{}}]){
   const x=fixture();
   assert.deepEqual(await verifyWebInstall(x.api,message,source,options),{ready:false});
   assert.equal(x.opened(),0);
  }
  for(const tab of [{id:42,url:'https://example.com/'},{id:42,url:WEB_INSTALL_URL,pendingUrl:'https://example.com/'}]){
   const x=fixture();x.api.tabs.get=async()=>tab;
   assert.deepEqual(await verifyWebInstall(x.api,message,sender,options),{ready:false});
   assert.equal(x.opened(),0);
  }
 }
});
