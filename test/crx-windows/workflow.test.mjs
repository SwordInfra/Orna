import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {needsWindows,shouldRunWindows} from '../../scripts/crx-windows-trigger.mjs';
test('Windows acceptance is change-scoped and only trusted branches stage fixtures',()=>{
 const y=readFileSync('.github/workflows/crx-windows-acceptance.yml','utf8');
 assert.match(y,/^  pull_request:/m);
 assert.match(y,/^  workflow_dispatch:/m);
 assert.match(y,/node scripts\/crx-windows-trigger\.mjs/);
 assert.match(y,/needs\.scope\.outputs\.windows == 'true'/);
 assert.match(y,/github\.event\.pull_request\.head\.repo\.full_name == github\.repository/);
 assert.match(y,/runs-on: .*'windows-2025'/);
 assert.ok(y.includes("run.mjs ${{ matrix.browser }}"));
 assert.doesNotMatch(y,/pull_request_target:|ORNA_CRX_PRODUCTION_SIGNING_KEY|continue-on-error:\s*true/);
 assert.match(y,/r2-fixture\.mjs cleanup/);
 assert.match(y,/cleanup-state\.test\.ps1/);
 assert.doesNotMatch(y,/experiment\/crx-windows-native-acceptance/);
 const linux=readFileSync('.github/workflows/validate.yml','utf8');
 assert.match(linux,/test\/crx-windows\/\*\.test\.mjs/);
});
test('Windows scope excludes macOS-specific, Linux-only, doc and version changes',()=>{
 for(const path of ['scripts/crx_package.py','scripts/crx-release.mjs','scripts/build-extension-payload.mjs','test/crx-acceptance/run.mjs','test/crx-acceptance/r2-fixture.mjs','test/crx-acceptance/native-series.mjs','test/crx-acceptance/deadline.mjs','test/crx-windows/policy.ps1','test/crx-windows/consent.ps1','test/crx-windows/cleanup-state.test.ps1','scripts/crx-windows-trigger.mjs','.github/workflows/crx-windows-acceptance.yml'])assert.equal(needsWindows([path]),true,path);
 for(const path of ['test/crx-acceptance/ui.applescript','test/crx-acceptance/recognize.swift','test/crx-acceptance/profile-ui.mjs','.github/workflows/crx-acceptance.yml','test/crx-windows/README.md','manifest.json','package.json','src/background.js','test/linux-edge-cloud.mjs'])assert.equal(needsWindows([path]),false,path);
});
test('manual dispatch and missing history run; incremental unrelated pushes do not',()=>{
 const e={action:'synchronize',before:'a'.repeat(40),after:'b'.repeat(40),pull_request:{base:{sha:'c'.repeat(40)},head:{sha:'b'.repeat(40)}}};
 assert.equal(shouldRunWindows('workflow_dispatch',{},()=>assert.fail()),true);
 assert.equal(shouldRunWindows('pull_request',e,refs=>{assert.deepEqual(refs,[e.before,e.after]);return ['src/background.js'];}),false);
 assert.equal(shouldRunWindows('pull_request',{...e,action:'opened'},refs=>{assert.deepEqual(refs,[e.pull_request.base.sha+'...'+e.after]);return ['test/crx-windows/policy.ps1'];}),true);
 assert.equal(shouldRunWindows('pull_request',e,()=>{throw Error('unavailable');}),true);
});

test('Windows 11 ARM64 acceptance is an explicit manual option without weakening the x64 production gate',()=>{
 const y=readFileSync('.github/workflows/crx-windows-acceptance.yml','utf8');
 const manual=y.split('\n  workflow_dispatch:\n')[1].split('\n  workflow_call:\n')[0];
 assert.match(manual,/windows11:\n\s+description:[^\n]+\n\s+type: boolean\n\s+default: false/);
 const native=y.split('\n  native:\n')[1].split('\n  cleanup:\n')[0];
 assert.ok(native.includes("runs-on: ${{ github.event_name == 'workflow_dispatch' && !inputs.release_gate && inputs.windows11 && 'windows-11-arm' || 'windows-2025' }}"));
 assert.ok(native.includes("ORNA_EXPECT_WINDOWS_11: ${{ github.event_name == 'workflow_dispatch' && !inputs.release_gate && inputs.windows11 }}"));
 assert.match(native,/Get-CimInstance Win32_OperatingSystem/);
 assert.match(native,/\$os\.ProductType -ne 1/);
 assert.match(native,/\$os\.Caption -notmatch 'Windows 11'/);
 assert.match(native,/\$env:RUNNER_ARCH -ne 'ARM64'/);
 assert.match(native,/runner-identity\.json/);
 assert.ok(native.includes("run.mjs ${{ matrix.browser }}"));
 const call=y.split('\n  workflow_call:\n')[1].split('\npermissions:')[0];
 assert.doesNotMatch(call,/windows11:/);
});

test('Windows Chrome qualification has an isolated fixture, native runner and cleanup without changing the current Edge release gate',()=>{
 const y=readFileSync('.github/workflows/crx-windows-acceptance.yml','utf8');
 const matrix = /browser: \$\{\{ fromJSON\(inputs\.release_gate && '\["edge"\]' \|\| '\["edge","chrome"\]'\) \}\}/;
 for(const name of ['fixture','native','cleanup']){
  const job=y.split('\n  '+name+':\n')[1]?.split(/\n  [\w-]+:\n/)[0];
  assert.match(job??'',matrix,name+' must run the same browser matrix');
  assert.ok(job.includes('windows-crx-fixture-${{ matrix.browser }}'),name+' must use its own fixture');
 }
 assert.ok(y.includes('prepare.py "$RUNNER_TEMP/crx-test" ${{ matrix.browser }}'));
 assert.ok(y.includes('run.mjs ${{ matrix.browser }}'));
 assert.ok(y.includes('crx-windows-${{ matrix.browser }}-evidence'));
 assert.match(y,/needs: \[scope, fixture, native, cleanup\]/);
});
