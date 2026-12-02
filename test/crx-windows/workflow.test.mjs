import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
test('Windows feasibility experiment is isolated from PR and production publication',()=>{
 const y=readFileSync('.github/workflows/crx-windows-experiment.yml','utf8');
 assert.match(y,/branches: \[experiment\/crx-windows-native-acceptance\]/);
 assert.match(y,/runs-on: windows-2025/);
 assert.match(y,/run\.mjs edge/);
 assert.doesNotMatch(y,/pull_request:|ORNA_CRX_PRODUCTION_SIGNING_KEY|continue-on-error:\s*true/);
 assert.match(y,/r2-fixture\.mjs cleanup/);
});
