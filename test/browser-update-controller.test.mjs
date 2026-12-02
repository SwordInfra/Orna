import test from 'node:test';
import assert from 'node:assert/strict';
import {createBrowserUpdateController,BROWSER_UPDATE_INTENT} from '../src/browser-update-controller.mjs';
const record={schema:1,token:'00000000-0000-4000-8000-000000000000',release:{kind:'extension',version:'0.0.56',sha256:'a'.repeat(64),size:123}};
function fixture(){
 const data={},calls=[],sender={url:'chrome-extension://orna/src/popup.html'},runtime={getManifest:()=>({version:'0.0.56'}),getURL:p=>'chrome-extension://orna/'+p,reload:()=>calls.push('reload')};
 const api={runtime,storage:{local:{get:async k=>({[k]:data[k]}),set:async v=>Object.assign(data,v),remove:async k=>delete data[k]}},tabs:{create:async opts=>{calls.push(opts.url);return {id:42}},get:async()=>({id:42,url:runtime.getURL('src/browser-update.html')}),update:async()=>{},remove:async()=>{}}};
 const controller=createBrowserUpdateController(api,{record:async()=>record,fetchOffer:async()=>({...record.release,version:'0.0.57'}),now:()=>1000,resume:{prepare:async(v,s)=>{assert.equal(s,sender);calls.push('prepare');return {target:v}},cancel:async()=>calls.push('cancel')}});
 return {controller,data,calls,sender,api,record};
}
test('check is passive, explicit Update opens a durable page and preserves resume intent',async()=>{
 const f=fixture();
 assert.equal((await f.controller.check()).availableVersion,'0.0.57');
 assert.deepEqual(f.calls,[]);
 await assert.rejects(()=>f.controller.install('0.0.58',f.sender));
 const state=await f.controller.install('0.0.57',f.sender);
 assert.equal(state.updating,true);
 assert.deepEqual(f.calls,['prepare','chrome-extension://orna/src/browser-update.html']);
 assert.equal(f.data[BROWSER_UPDATE_INTENT].target,'0.0.57');
 assert.equal(f.data[BROWSER_UPDATE_INTENT].tabId,42);
});
test('completion requires approved tab and actual committed receipt before reload',async()=>{
 const f=fixture();await f.controller.check();await f.controller.install('0.0.57',f.sender);
 const tab={id:42},sender={url:f.api.runtime.getURL('src/browser-update.html'),tab};
 await assert.rejects(()=>f.controller.finish('0.0.57',{...sender,tab:{id:12}}));
 await assert.rejects(()=>f.controller.finish('0.0.57',sender));
 f.record.release.version='0.0.57';
 await f.controller.finish('0.0.57',sender);
 assert.equal(f.calls.at(-1),'reload');assert.equal(f.data[BROWSER_UPDATE_INTENT],undefined);
});
