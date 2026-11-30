import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

test('legacy bundled installer is not published during transition',()=>{
  const yaml=readFileSync(new URL('../.github/workflows/macos-installer.yml',import.meta.url),'utf8');
  assert.doesNotMatch(yaml,/^  release:/m);
  assert.doesNotMatch(yaml,/Publish production installer/);
  assert.doesNotMatch(yaml,/CLOUDFLARE_API_TOKEN|ORNA_UPDATE_SIGNING_KEY/);
});
test('native preview workflow is scoped to native changes or manual dispatch',()=>{
  const yaml=readFileSync(new URL('../.github/workflows/macos-installer.yml',import.meta.url),'utf8');
  const triggers=yaml.split('\npermissions:')[0];
  assert.match(triggers,/pull_request:\n    paths:\n/);
  assert.match(triggers,/push:\n    branches: \[main\]\n    paths:\n/);
  assert.match(triggers,/workflow_dispatch:/);
  assert.doesNotMatch(triggers,/'manifest\.json'|'package\*\.json'|'src\/\*\*'|'test\/\*\*'/);
  assert.match(triggers,/'installer\/macos\/\*\*'/);
});
