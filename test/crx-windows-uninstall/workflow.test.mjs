import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {needsUninstall,shouldRunUninstall} from './scope.mjs';
import {needsMacOS} from '../../scripts/crx-macos-trigger.mjs';
import {needsWindows} from '../../scripts/crx-windows-trigger.mjs';

test('uninstall-only changes do not allocate regular Windows or macOS release runners',()=>{
 for(const p of ['test/crx-windows-uninstall/run.mjs','test/crx-windows-uninstall/uninstall-consent.ps1','test/crx-windows-uninstall/scope.mjs','.github/workflows/crx-windows-uninstall.yml']){
  assert.equal(needsUninstall([p]),true,p);
  assert.equal(needsWindows([p]),false,p);
  assert.equal(needsMacOS([p]),false,p);
 }
 for(const p of ['src/background.js','src/cloud-progress.mjs','manifest.json','test/crx-windows-uninstall/README.md'])assert.equal(needsUninstall([p]),false,p);
 assert.equal(needsUninstall(['test/crx-windows/policy.ps1']),true);
});
test('uninstall has its own trusted, fail-closed dual-Windows workflow and is never a publication dependency',()=>{
 const y=readFileSync('.github/workflows/crx-windows-uninstall.yml','utf8');
 assert.match(y,/^  pull_request:/m);
 assert.match(y,/^  workflow_dispatch:/m);
 assert.doesNotMatch(y,/workflow_call:|pull_request_target:|continue-on-error:\s*true|PRODUCTION_SIGNING_KEY|macos-/);
 assert.match(y,/windows-2025/);
 assert.match(y,/windows-11-arm/);
 assert.match(y,/fail-fast: false/);
 assert.match(y,/github\.event\.pull_request\.head\.repo\.full_name == github\.repository/);
 assert.match(y,/test\/crx-windows-uninstall\/run\.mjs/);
 assert.match(y,/r2-fixture\.mjs cleanup/);
 assert.match(y,/needs: \[fixture, uninstall\]/);
 const release=readFileSync('.github/workflows/extension-release.yml','utf8');
 const regular=readFileSync('.github/workflows/crx-windows-acceptance.yml','utf8');
 const harness=readFileSync('test/crx-acceptance/run.mjs','utf8');
 assert.doesNotMatch(release,/crx-windows-uninstall/);
 assert.doesNotMatch(regular,/crx-windows-uninstall|run\.mjs.*uninstall/);
 assert.doesNotMatch(harness,/windows-uninstall|uninstallConfirmed|unrelatedPolicy/);
 const script=readFileSync('test/crx-windows-uninstall/run.mjs','utf8');
 assert.doesNotMatch(script,/offerUpdate|verifyNativeSeries|requestUpdateCheck/);
 const validate=readFileSync('.github/workflows/validate.yml','utf8');
 assert.match(validate,/test\/crx-windows-uninstall\/\*\.test\.mjs/);
});
test('scope skips unrelated incremental PR pushes and fails safe if history is missing',()=>{
 const e={action:'synchronize',before:'a'.repeat(40),after:'b'.repeat(40),pull_request:{base:{sha:'c'.repeat(40)},head:{sha:'b'.repeat(40)}}};
 assert.equal(shouldRunUninstall('workflow_dispatch',{},()=>assert.fail()),true);
 assert.equal(shouldRunUninstall('pull_request',e,()=>['src/cloud-progress.mjs']),false);
 assert.equal(shouldRunUninstall('pull_request',e,()=>['test/crx-windows-uninstall/run.mjs']),true);
 assert.equal(shouldRunUninstall('pull_request',e,()=>{throw Error('missing history');}),true);
});
