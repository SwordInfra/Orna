import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {assertExtensionGate} from '../scripts/check-extension-gate.mjs';
const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8');
const required=['package','validate','real-edge','real-chrome','upgrade-retention','independent-smoke'];
test('the extension gate fails closed on every missing, skipped, failed or cancelled dependency',()=>{
  const good=Object.fromEntries(required.map(name=>[name,{result:'success'}]));
  assert.doesNotThrow(()=>assertExtensionGate(good));
  for(const name of required){
    const missing={...good};delete missing[name];assert.throws(()=>assertExtensionGate(missing));
    for(const result of ['failure','skipped','cancelled'])assert.throws(()=>assertExtensionGate({...good,[name]:{result}}));
  }
});
test('one always-present PR gate and main release share the candidate artifact and mandatory browser checks',()=>{
  const gate=read('.github/workflows/extension-gate.yml');
  assert.match(gate,/pull_request:\s*\n\s*workflow_call:/);
  assert.match(gate,/name: Required extension gate/);
  assert.match(gate,/if: \$\{\{ always\(\) \}\}/);
  assert.match(gate,/needs: \[package, validate, real-edge, real-chrome, upgrade-retention, independent-smoke\]/);
  assert.match(gate,/name: orna-extension\n/);
  const release=read('.github/workflows/extension-release.yml');
  assert.match(release,/uses: \.\/\.github\/workflows\/extension-gate\.yml/);
  assert.match(release,/needs: \[preflight, extension-gate\]/);
  assert.match(release,/name: orna-extension\n/);
  assert.doesNotMatch(release,/build-installer-payload/);
  for(const name of ['linux-edge-cloud','linux-chrome-native','upgrade-retention','independent-browser-smoke']){
    const workflow=read('.github/workflows/'+name+'.yml');
    assert.match(workflow,/workflow_call:/);
    assert.match(workflow,/\.\/\.github\/actions\/acceptance-payload/);
  }
});
