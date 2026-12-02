import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const workflow=readFileSync('.github/workflows/crx-acceptance.yml','utf8');
const validate=readFileSync('.github/workflows/validate.yml','utf8');
test('native CRX acceptance is independent of PR checks and runs both real browsers on manual dispatch',()=>{
 assert.match(workflow,/^on:\s*\n  workflow_dispatch:\s*$/m);
 assert.doesNotMatch(workflow,/^  (pull_request|push|pull_request_target|workflow_call):/m);
 assert.match(workflow,/runs-on: macos-15/);
 assert.match(workflow,/browser: \[edge, chrome\]/);
 assert.doesNotMatch(workflow,/continue-on-error:\s*true/);
 assert.match(workflow,/run\.mjs/);
});
test('Linux PR validation retains all CRX harness tests and does not require production services',()=>{
 assert.match(validate,/runs-on: ubuntu-latest/);
 assert.match(validate,/python3 test\/crx-acceptance\/prepare_test\.py/);
 assert.match(validate,/node --test test\/crx-acceptance\/\*\.test\.mjs/);
 assert.doesNotMatch(validate,/macos-15|r2-fixture\.mjs stage/);
});
