import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {verifyNativeRemoval,extensionDetailsUrl} from './uninstall.mjs';

const id='c'.repeat(32);
test('removal opens only an exact disposable extension details URL',()=>{
 assert.equal(extensionDetailsUrl(id),'edge://extensions/?id='+id);
 for(const invalid of ['','a'.repeat(31),'a'.repeat(31)+'q',id+'&remove=1'])assert.throws(()=>extensionDetailsUrl(invalid),/identity/);
});
test('native removal requires UI confirmation, revoked policies, unchanged unrelated policy and restart persistence',async()=>{
 const calls=[];let present=true,revoked=false,restarted=false;
 const fixture={
  installed:async()=>present,
  clickRemove:async()=>{calls.push('click');},
  confirmRemove:async()=>{calls.push('confirm');present=false;return true;},
  wait:async (probe,ms,label)=>assert.ok(await probe(),label),
  seedUnrelated:async()=>calls.push('seed'),
  revoke:async()=>{calls.push('revoke');revoked=true;},
  checkRegistry:async()=>{assert.ok(revoked);calls.push('registry');},
  restart:async()=>{calls.push('restart');restarted=true;},
  policyAbsent:async()=>restarted&&revoked,
  verifyGone:async()=>!present&&restarted
 };
 await verifyNativeRemoval(fixture);
 assert.deepEqual(calls,['click','confirm','seed','revoke','registry','restart','registry']);
 await assert.rejects(()=>verifyNativeRemoval({...fixture,installed:async()=>false}),/not installed/);
 present=true;revoked=false;restarted=false;
 await assert.rejects(()=>verifyNativeRemoval({...fixture,confirmRemove:async()=>false}),/confirmation/);
 present=true;revoked=false;restarted=false;
 await assert.rejects(()=>verifyNativeRemoval({...fixture,checkRegistry:async()=>{throw Error('foreign policy changed');}}),/foreign policy changed/);
 present=true;revoked=false;restarted=false;
 await assert.rejects(()=>verifyNativeRemoval({...fixture,verifyGone:async()=>false}),/restart/);
});
test('Windows harness uses browser UI and preserves exact foreign sentinel, not a forced extension removal API',()=>{
 const run=readFileSync('test/crx-acceptance/run.mjs','utf8');
 const adapter=readFileSync('test/crx-windows/uninstall.mjs','utf8');
 const ps=readFileSync('test/crx-windows/uninstall-policy.ps1','utf8');
 assert.match(run,/if\(win\).*windows-uninstall/s);
 assert.match(run,/uninstallConfirmed=true/);
 assert.match(adapter,/getByRole\('button'/);
 assert.doesNotMatch(adapter,/developerPrivate|management\.uninstall|Preferences|rmSync/);
 assert.match(ps,/ShowHomeButton/);
 assert.match(ps,/Remove-ItemProperty/);
 assert.match(ps,/refuse cleanup/i);
 assert.match(ps,/ExtensionInstallSources/);
 assert.match(ps,/ExtensionInstallAllowlist/);
});
