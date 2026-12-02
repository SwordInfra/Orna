import test from 'node:test';
import assert from 'node:assert/strict';
import {needsMacOS,comparisonForEvent,shouldRunMacOS} from '../scripts/crx-macos-trigger.mjs';

const event={action:'synchronize',before:'a'.repeat(40),after:'b'.repeat(40),pull_request:{base:{sha:'c'.repeat(40)},head:{sha:'b'.repeat(40)}}};

test('only package format, policy generator and real acceptance harness require macOS',()=>{
 for(const path of ['scripts/crx_package.py','scripts/build-installer-payload.mjs','test/crx-acceptance/prepare.py','test/crx-acceptance/run.mjs','test/crx-acceptance/r2-fixture.mjs','test/crx-acceptance/ui.applescript','test/crx-acceptance/recognize.swift','test/crx-acceptance/profile-ui.mjs','test/crx-acceptance/policy-state.mjs','scripts/crx-release.mjs','.github/workflows/crx-acceptance.yml','scripts/crx-macos-trigger.mjs'])assert.equal(needsMacOS([path]),true,path);
 for(const path of ['test/linux-edge-cloud.mjs','test/edge-startup.mjs','src/web-install.mjs','src/installed-update.mjs','src/background.js','manifest.json','package.json','test/crx-package-test.py','test/crx-acceptance/README.md','test/crx-acceptance/profile-ui.test.mjs'])assert.equal(needsMacOS([path]),false,path);
});
test('new PR compares full change set; synchronize compares only previous and current head',()=>{
 assert.deepEqual(comparisonForEvent('pull_request',event),[event.before,event.after]);
 assert.deepEqual(comparisonForEvent('pull_request',{...event,action:'opened'}),[event.pull_request.base.sha+'...'+event.after]);
 assert.deepEqual(comparisonForEvent('pull_request',{...event,action:'reopened'}),[event.pull_request.base.sha+'...'+event.after]);
 assert.equal(comparisonForEvent('workflow_dispatch',{}),null);
});
test('missing comparison or failed git diff fails safe; dispatch always runs',()=>{
 assert.equal(shouldRunMacOS('workflow_dispatch',{},()=>assert.fail('no diff needed')),true);
 assert.equal(shouldRunMacOS('pull_request',event,()=>['test/linux-edge-cloud.mjs']),false);
 assert.equal(shouldRunMacOS('pull_request',event,()=>['scripts/crx_package.py']),true);
 assert.equal(shouldRunMacOS('pull_request',{...event,before:'0'.repeat(40)},()=>assert.fail('invalid revision')),true);
 assert.equal(shouldRunMacOS('pull_request',event,()=>{throw Error('missing old revision')}),true);
});
