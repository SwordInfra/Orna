import test from 'node:test';
import assert from 'node:assert/strict';
import {createInstalledUpdateCheck} from '../src/installed-update.mjs';
function setup(version='0.0.9',current='0.0.8',key=true){
  const calls=[]; const data={};
  const runtime={getManifest:()=>({version:current,...(key?{key:'direct'}:{})}),getURL:p=>'chrome-extension://test/'+p,reload:()=>calls.push('reload')};
  const storage={local:{get:async k=>({[k]:data[k]}),set:async v=>Object.assign(data,v)}};
  const fetcher=async(url,opts)=>{assert.equal(url,runtime.getURL('installed-version.json'));assert.equal(opts.cache,'no-store');return Response.json({version});};
  return {calls,check:createInstalledUpdateCheck({runtime,storage},fetcher)};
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
