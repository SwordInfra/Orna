import test from 'node:test';
import assert from 'node:assert/strict';
import {createNativeUpdateController,fetchPublishedVersion,registerNativeUpdate,UPDATE_STATE_KEY} from '../src/crx-update-controller.mjs';

const id='a'.repeat(32),version='0.0.64',feed='https://assets.swordlab.dev/orna/crx/update.xml';
const manifest={version,update_url:feed};
const release=(v='0.0.65')=>({id,version:v,url:'https://assets.swordlab.dev/orna/crx/releases/'+'b'.repeat(64)+'/Orna-'+v+'.crx'});
const tick=()=>new Promise(r=>setImmediate(r));
function fixture({initial={},granted=true}={}){
 let data={...initial},now=1000,published=release(),reply,failReload=false,fetches=0;
 const calls=[],events=[],messages=[];
 const runtime={id,getManifest:()=>manifest,getURL:path=>'chrome-extension://'+id+'/'+path,
   onUpdateAvailable:{addListener:fn=>events.push(fn)},onMessage:{addListener:fn=>messages.push(fn)},
   requestUpdateCheck:fn=>{calls.push('native');reply=fn;},
   reload:()=>{calls.push('reload');if(failReload)throw Error('reload failed');}};
 const api={runtime,permissions:{contains:async()=>granted},storage:{session:{get:async()=>data,set:async patch=>{data={...data,...patch};}}}};
 const options={now:()=>now,fetcher:async()=>{fetches++;return new Response(JSON.stringify(published),{status:200});}};
 const ctrl=createNativeUpdateController(api,options);
 return {api,options,ctrl,calls,events,messages,advance:ms=>now+=ms,setRelease:r=>published=r,
   reply:(status,v,error)=>{runtime.lastError=error?{message:error}:undefined;reply(status,v?{version:v}:undefined);delete runtime.lastError;},
   failReload:()=>failReload=true,get fetches(){return fetches;},get data(){return data;}};
}
test('release discovery verifies identity and immutable release URL; never sends credentials',async()=>{
 let seen;
 assert.equal(await fetchPublishedVersion(id,async(url,init)=>{seen={url,init};return new Response(JSON.stringify(release()));}),'0.0.65');
 assert.equal(seen.url,'https://swordlab.dev/api/products/orna/install/crx');
 assert.equal(seen.init.credentials,'omit');assert.equal(seen.init.redirect,'error');
 for(const bad of [{...release(),id:'c'.repeat(32)},{...release(),url:'https://evil.test/Orna-0.0.65.crx'},release('65536.0.1'),{...release(),version:'0.0.66'}]){
  await assert.rejects(fetchPublishedVersion(id,async()=>new Response(JSON.stringify(bad))));
 }
 await assert.rejects(fetchPublishedVersion(id,()=>new Promise(()=>{}),20),/timed out/);
});
test('opening UI and repeatedly checking versions never consumes native check; cache applies only to automatic discovery',async()=>{
 const x=fixture();
 assert.equal((await x.ctrl.discover()).latest,'0.0.65');
 assert.equal((await x.ctrl.discover()).latest,'0.0.65');
 assert.equal(x.fetches,1);
 await x.ctrl.discover({force:true});await x.ctrl.discover({force:true});
 assert.equal(x.fetches,3);assert.deepEqual(x.calls,[]);
 x.setRelease(release(version));assert.equal((await x.ctrl.discover({force:true})).phase,'current');
 await x.ctrl.install();assert.deepEqual(x.calls,[]);
});
test('native check only on install; callback is discovery, event is readiness; duplicate install is single flight',async()=>{
 const x=fixture();await x.ctrl.discover();
 await Promise.all([x.ctrl.install(),x.ctrl.install()]);
 assert.deepEqual(x.calls,['native']);assert.equal((await x.ctrl.snapshot()).phase,'installing');
 x.reply('update_available','0.0.65');await tick();
 assert.equal((await x.ctrl.snapshot()).phase,'installing');assert.equal((await x.ctrl.snapshot()).ready,'');assert.deepEqual(x.calls,['native']);
 await x.ctrl.onReady('0.0.65');assert.equal((await x.ctrl.snapshot()).phase,'restarting');assert.deepEqual(x.calls,['native','reload']);
 await x.ctrl.onReady('0.0.65');assert.deepEqual(x.calls,['native','reload']);
});
test('ready event before callback wins, and passive events never reload until user asks',async()=>{
 const x=fixture();await x.ctrl.discover();await x.ctrl.install();
 await x.ctrl.onReady('0.0.65');x.reply('no_update');await tick();
 assert.equal((await x.ctrl.snapshot()).phase,'restarting');assert.deepEqual(x.calls,['native','reload']);
 const y=fixture();await y.ctrl.onReady('0.0.66');
 assert.equal((await y.ctrl.snapshot()).phase,'ready');assert.deepEqual(y.calls,[]);
 await y.ctrl.install();assert.deepEqual(y.calls,['reload']);
});
test('throttled and no_update preserve known release; check retry does not consume native allowance',async()=>{
 const x=fixture();await x.ctrl.discover();await x.ctrl.install();x.reply('throttled');await tick();
 assert.equal((await x.ctrl.snapshot()).phase,'throttled');assert.equal((await x.ctrl.snapshot()).latest,'0.0.65');
 await x.ctrl.discover({force:true});assert.equal((await x.ctrl.snapshot()).phase,'throttled');assert.deepEqual(x.calls,['native']);
 await x.ctrl.install();x.reply('no_update');await tick();
 assert.equal((await x.ctrl.snapshot()).phase,'native-unavailable');assert.equal((await x.ctrl.snapshot()).latest,'0.0.65');
});
test('worker restart preserves in-flight intent; timeouts never reload unready package',async()=>{
 const x=fixture();await x.ctrl.discover();await x.ctrl.install();
 const restored=createNativeUpdateController(x.api,x.options);await restored.install();
 assert.deepEqual(x.calls,['native']);
 x.advance(91000);assert.equal((await restored.snapshot()).phase,'install-error');
 await restored.onReady('0.0.65');assert.equal((await restored.snapshot()).phase,'ready');assert.deepEqual(x.calls,['native']);
 await restored.install();assert.deepEqual(x.calls,['native','reload']);
});
test('reload failure retains actual staged version and retries without another native check',async()=>{
 const x=fixture();await x.ctrl.onReady('0.0.65');x.failReload();await x.ctrl.install();
 assert.equal((await x.ctrl.snapshot()).phase,'install-error');assert.equal((await x.ctrl.snapshot()).ready,'0.0.65');assert.deepEqual(x.calls,['reload']);
});
test('automatic discovery never asks optional access, no permission does not claim current',async()=>{
 const x=fixture({granted:false});assert.equal((await x.ctrl.discover()).phase,'idle');
 assert.equal((await x.ctrl.discover({force:true})).phase,'check-error');assert.equal(x.fetches,0);assert.deepEqual(x.calls,[]);
});
test('background registration accepts only own popup/library, keeps installed distribution guard',async()=>{
 const x=fixture();registerNativeUpdate(x.api,x.options);
 assert.equal(x.messages.length,1);assert.equal(x.events.length,1);
 const dispatch=(sender,action)=>new Promise(resolve=>{const keep=x.messages[0]({namespace:'orna-crx-update',action},sender,resolve);if(!keep)resolve(null);});
 assert.equal(await dispatch({id,url:'https://swordlab.dev/'},'install'),null);
 assert.equal(await dispatch({id:'b'.repeat(32),url:'chrome-extension://'+id+'/src/library.html'},'install'),null);
 assert.equal((await dispatch({id,url:'chrome-extension://'+id+'/src/library.html#settings-update'},'discover')).latest,'0.0.65');
 assert.deepEqual(x.calls,[]);
 const y=fixture();y.api.runtime.getManifest=()=>({version});assert.equal(registerNativeUpdate(y.api,y.options),null);assert.equal(y.messages.length,0);
});
test('stale persisted state from old installed version is not accepted',async()=>{
 const x=fixture({initial:{[UPDATE_STATE_KEY]:{installed:'0.0.63',latest:'0.0.64',ready:'0.0.64',phase:'ready',revision:5}}});
 assert.equal((await x.ctrl.snapshot()).ready,'');await x.ctrl.install();assert.deepEqual(x.calls,[]);
});
