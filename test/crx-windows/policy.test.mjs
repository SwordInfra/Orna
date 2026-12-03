import test from 'node:test';
import assert from 'node:assert/strict';
import {windowsPolicy,verifyAutomaticPolicyRefresh} from './policy.mjs';
const nonce='a'.repeat(32),account='b'.repeat(32),prefix='orna/crx-ci/'+nonce+'/',url='https://assets.swordlab.dev/'+prefix,installUrl='https://swordlab.dev/products/orna/download/ci/'+nonce+'/';
const meta={id:'c'.repeat(32),browser:'edge',versions:['0.0.58','0.0.59','0.0.60','0.0.61','0.0.62','0.0.63'],r2Account:account,url,installUrl,source:installUrl+'*',assetSource:url+'*',r2Source:'https://'+account+'.r2.cloudflarestorage.com/swordlab-downloads/'+prefix+'*'};
test('only exact fixture sources and disposable identity are authorized',()=>{
 assert.deepEqual(windowsPolicy(meta),{browser:'edge',ExtensionInstallSources:[meta.source,meta.assetSource,meta.r2Source],ExtensionInstallAllowlist:[meta.id]});
 for(const bad of [{source:'*'},{assetSource:'https://assets.swordlab.dev/*'},{r2Source:'https://evil.test/*'},{id:'bad'},{url:'https://assets.swordlab.dev/orna/crx/'}])assert.throws(()=>windowsPolicy({...meta,...bad}));
});


test('automatic refresh requires absent policy before authorization and the same live browser afterwards',async()=>{
 const policy=windowsPolicy(meta);
 const rows=Object.entries(policy).filter(([k])=>k!=='browser').map(([name,value])=>({name,value,source:'Platform',scope:'Current user',level:'Mandatory',status:'OK'}));
 const events=[];let active=false,pid=123;
 const fixture={meta,processId:()=>pid,read:async()=>{events.push('read');return active?rows:[];},apply:async()=>events.push('apply'),refresh:async()=>{events.push('native-refresh');active=true;},wait:async probe=>assert.equal(await probe(),true)};
 await verifyAutomaticPolicyRefresh(fixture);
 assert.deepEqual(events,['read','apply','native-refresh','read']);
 await assert.rejects(()=>verifyAutomaticPolicyRefresh(fixture),/already active/);
 active=false;
 await assert.rejects(()=>verifyAutomaticPolicyRefresh({...fixture,refresh:async()=>{pid++;active=true;}}),/process changed/);
 active=false;
 await assert.rejects(()=>verifyAutomaticPolicyRefresh({...fixture,refresh:async()=>{},wait:async probe=>{if(!await probe())throw Error('not active');}}),/not active/);
});

test('silent refresh targets only the existing disposable Edge profile with no startup window',async()=>{
 const {silentRefreshArgs}=await import('./policy.mjs');
 assert.deepEqual(silentRefreshArgs('C:\\runner temp\\profile'),[
  '--user-data-dir=C:\\runner temp\\profile','--refresh-platform-policy','--no-startup-window'
 ]);
 for(const path of ['',null,'--no-sandbox'])assert.throws(()=>silentRefreshArgs(path),/profile/i);
});

test('automatic policy acceptance rejects new browser pages even if exact policy is active',async()=>{
 const policy=windowsPolicy(meta);
 const rows=Object.entries(policy).filter(([k])=>k!=='browser').map(([name,value])=>({name,value,source:'Platform',scope:'Current user',level:'Mandatory',status:'OK'}));
 let active=false,quiet=true;
 await assert.rejects(verifyAutomaticPolicyRefresh({
  meta,processId:()=>123,read:async()=>active?rows:[],apply:async()=>{},
  refresh:async()=>{active=true;quiet=false;},
  assertQuiet:()=>{if(!quiet)throw Error('refresh opened a page');},
  wait:async probe=>assert.equal(await probe(),true)
 }),/refresh opened a page/);
});

test('Windows enrollment inspection has its own bounded budget and diagnostics before any policy mutation',async()=>{
 const {policyCommandTimeout}=await import('./policy.mjs');
 assert.equal(policyCommandTimeout('policy.ps1',['apply']),120000);
 assert.equal(policyCommandTimeout('policy.ps1',['remove']),25000);
 assert.equal(policyCommandTimeout('consent.ps1',[]),25000);
 const {readFileSync}=await import('node:fs');
 const ps=readFileSync('test/crx-windows/policy.ps1','utf8');
 for(const stage of ['computer-system','operating-system','device-registration','scheduled-tasks','check-existing-policy','write-test-policy'])assert.ok(ps.includes("'"+stage+"'"),stage);
 assert.ok(ps.indexOf("Write-Stage 'scheduled-tasks'")<ps.indexOf('Write-CleanupState $marker @()'));
});
