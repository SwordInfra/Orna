import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const workflow=readFileSync('.github/workflows/crx-acceptance.yml','utf8');
const validate=readFileSync('.github/workflows/validate.yml','utf8');
test('native CRX acceptance runs for scoped PR changes, manual dispatch or release calls',()=>{
 assert.match(workflow,/^  pull_request:/m);
 assert.match(workflow,/^  workflow_dispatch:/m);
 assert.doesNotMatch(workflow,/^  (push|pull_request_target):/m);
 assert.match(workflow,/^  workflow_call:/m);
 assert.match(workflow,/node scripts\/crx-macos-trigger\.mjs/);
 assert.match(workflow,/needs\.scope\.outputs\.macos == 'true'/);
 assert.match(workflow,/github\.event\.pull_request\.head\.repo\.full_name == github\.repository/);
 assert.match(workflow,/^    runs-on: macos-15-intel$/m);
 assert.match(workflow,/browser: \[edge, chrome\]/);
 assert.doesNotMatch(workflow,/max-parallel:\s*1\b/);
 assert.match(workflow,/fail-fast: false/);
 assert.match(workflow,/nonce=\$\(openssl rand -hex 16\)/);
 assert.ok(workflow.includes('crx-macos-${{ matrix.browser }}-https-evidence'));
 assert.match(workflow,/ORNA_CRX_CI_WRANGLER_JS=\$cli/);
 assert.doesNotMatch(workflow,/continue-on-error:\s*true/);
 assert.match(workflow,/run\.mjs/);
});
test('Linux PR validation retains all CRX harness tests and does not require production services',()=>{
 assert.match(validate,/runs-on: ubuntu-24\.04/);
 assert.match(validate,/npx playwright install --with-deps --no-shell chromium/);
 assert.match(validate,/npm run test:browser/);
 assert.match(validate,/python3 test\/crx-acceptance\/prepare_test\.py/);
 assert.match(validate,/node --test test\/crx-acceptance\/\*\.test\.mjs/);
 assert.doesNotMatch(validate,/macos-15|r2-fixture\.mjs stage/);
});
test('native retention exercises the application library after verified cutover',()=>{
 const run=readFileSync('test/crx-acceptance/run.mjs','utf8');
 assert.ok(run.includes('openApplicationLibrary(chrome.storage.local)'));
 assert.doesNotMatch(run,/openAccountLibrary\(/);
 assert.match(run,/lease\.revision\(\)/);
});
