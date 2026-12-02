import test from 'node:test';
import assert from 'node:assert/strict';
import {createInstalledUpdateCheck} from '../src/installed-update.mjs';
function setup(version='0.0.9',current='0.0.8',key=true){
  let now=100000;
  const calls=[]; const data={};
  const runtime={getManifest:()=>({version:current,...(key?{key:'direct'}:{})}),getURL:p=>'chrome-extension://test/'+p,reload:()=>calls.push('reload')};
  const storage={local:{get:async k=>({[k]:data[k]}),set:async v=>Object.assign(data,v)}};
  const fetcher=async(url,opts)=>{assert.equal(url,runtime.getURL('installed-version.json'));assert.equal(opts.cache,'no-store');return Response.json({version});};
  return {calls,data,advance:ms=>now+=ms,check:createInstalledUpdateCheck({runtime,storage},fetcher,{now:()=>now})};
}
test('direct distribution reloads once when newer files are present',async()=>{
 const x=setup(); await x.check();await x.check();assert.deepEqual(x.calls,['reload']);
});
test('same version, downgrade, invalid marker and store builds never reload',async()=>{
 for(const x of [setup('0.0.8'),setup('0.0.7'),setup('invalid'),setup('0.0.9','0.0.8',false)]){await x.check();assert.deepEqual(x.calls,[]);}
});
test('missing update marker fails closed and retries later',async()=>{
 let reload=0;
 const check=createInstalledUpdateCheck({runtime:{getManifest:()=>({version:'0.0.8',key:'direct'}),getURL:p=>p,reload:()=>reload++},storage:{local:{get:async()=>({}),set:async()=>{}}}},async()=>{throw Error('missing')});
 await check();assert.equal(reload,0);
});

test('failed activation is retried with cooldown and a bounded budget',async()=>{
 const x=setup(); await x.check(); await x.check();
 assert.equal(x.calls.length,1);
 x.advance(60000); await x.check(); assert.equal(x.calls.length,2);
 x.advance(60000); await x.check(); assert.equal(x.calls.length,3);
 x.advance(60000); await x.check(); assert.equal(x.calls.length,3);
});
test('a legacy single-attempt marker does not prevent recovery',async()=>{
 const x=setup(); x.data.ornaDirectReloadAttempt='0.0.8->0.0.9';
 await x.check(); assert.equal(x.calls.length,1);
});
test('native activation reports running version and uses the managed disk version even when marker is stale',async()=>{
 const calls=[], data={}; let message;
 const runtime={getManifest:()=>({version:'0.0.8',key:'direct',permissions:['nativeMessaging']}),getURL:p=>p,getPlatformInfo:async()=>({os:'mac'}),sendNativeMessage:async(host,request)=>{assert.equal(host,'dev.swordlab.orna');message=request;return {version:'0.0.9'};},reload:()=>calls.push('reload')};
 const storage={local:{get:async k=>({[k]:data[k]}),set:async v=>Object.assign(data,v)}};
 const check=createInstalledUpdateCheck({runtime,storage},async()=>Response.json({version:'0.0.8'}));
 assert.equal(await check(),true);assert.equal(message.version,'0.0.8');assert.match(message.profile,/^[a-f0-9-]{36}$/);assert.deepEqual(calls,['reload']);
});
test('native host failure falls back to local signed-payload marker',async()=>{
 let reload=0;const data={};
 const runtime={getManifest:()=>({version:'0.0.8',key:'direct',permissions:['nativeMessaging']}),getURL:p=>p,getPlatformInfo:async()=>({os:'mac'}),sendNativeMessage:async()=>{throw Error('no host')},reload:()=>reload++};
 const storage={local:{get:async k=>({[k]:data[k]}),set:async v=>Object.assign(data,v)}};
 assert.equal(await createInstalledUpdateCheck({runtime,storage},async()=>Response.json({version:'0.0.9'}))(),true);assert.equal(reload,1);
});

test('Windows direct distribution uses the native activation host',async()=>{
 const data={};let reports=0,reload=0;
 const runtime={getManifest:()=>({version:'0.0.8',key:'direct',permissions:['nativeMessaging']}),getURL:p=>p,getPlatformInfo:async()=>({os:'win'}),sendNativeMessage:async(host,request)=>{assert.equal(host,'dev.swordlab.orna');assert.equal(request.version,'0.0.8');reports++;return {version:'0.0.9'};},reload:()=>reload++};
 const storage={local:{get:async k=>({[k]:data[k]}),set:async v=>Object.assign(data,v)}};
 const check=createInstalledUpdateCheck({runtime,storage},async()=>Response.json({version:'0.0.8'}));
 assert.equal(await check(),true);assert.equal(reports,1);assert.equal(reload,1);
});

test('browser-managed CRX does not use the legacy marker, Native Host or manual reload',async()=>{
 const calls=[];
 const runtime={getManifest:()=>({key:'crx',version:'0.0.57',update_url:'https://assets.swordlab.dev/orna/crx/update.xml'}),reload:()=>calls.push('reload'),getURL:()=>calls.push('marker'),sendNativeMessage:()=>calls.push('native')};
 assert.equal(await createInstalledUpdateCheck({runtime},()=>calls.push('fetch'))(),false);
 assert.deepEqual(calls,[]);
});
