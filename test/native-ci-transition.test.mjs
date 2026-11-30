import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
test('native CI is scoped to native source changes or explicit dispatch, not plugin version bumps',()=>{
  const yaml=read('.github/workflows/macos-installer.yml');
  const triggers=yaml.split('\npermissions:')[0];
  assert.match(triggers,/pull_request:\n    paths:\n/);
  assert.match(triggers,/push:\n    branches: \[main\]\n    paths:\n/);
  assert.match(triggers,/workflow_dispatch:/);
  assert.doesNotMatch(triggers,/'manifest\.json'|'package\*\.json'|'src\/\*\*'|'test\/\*\*'|'scripts\/build-installer-payload\.mjs'/);
  assert.match(triggers,/'installer\/macos\/\*\*'/);
  assert.match(yaml,/preflight:\n    runs-on: ubuntu-latest/);
  assert.match(yaml,/publish:[\s\S]*?runs-on: ubuntu-latest/);
  assert.equal([...yaml.matchAll(/runs-on: macos-15/g)].length,1);
});
test('new DMG contains native app only and uses independent version',()=>{
  const build=read('installer/macos/scripts/build-macos.sh');
  assert.match(build,/VERSION=\$\(cat "\$ROOT\/version\.txt"\)/);
  assert.doesNotMatch(build,/PAYLOAD|manifest\.json|Contents\/Resources\/Extension"/);
  assert.match(build,/ExtensionPublicKey\.txt/);
  assert.match(read('scripts/release-version.mjs'),/installer\/macos\/version\.txt/);
  assert.doesNotMatch(read('scripts/release-version.mjs'),/manifest\.json/);
  assert.match(read('installer/macos/version.txt').trim(),/^\d+\.\d+\.\d+$/);
});
