import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';

const read=name=>readFileSync('.github/workflows/'+name+'.yml','utf8');
const job=(yaml,name)=>{
 const part=yaml.split('\n  '+name+':\n')[1];
 assert.ok(part,'missing job '+name);
 return part.split(/\n  [\w-]+:\n/)[0];
};
const platforms=[
 ['macos','crx-acceptance','macos',['SCOPE','PAYLOAD','NATIVE']],
 ['windows','crx-windows-acceptance','windows',['SCOPE','FIXTURE','NATIVE','CLEANUP']],
];

test('production publication requires successful native acceptance from both platforms in the same workflow run',()=>{
 const release=read('extension-release');
 for(const [platform,workflow] of platforms){
  const gate=job(release,'native-'+platform);
  assert.match(gate,/needs: preflight/);
  assert.match(gate,/needs\.preflight\.outputs\.crx_publish == 'true'/);
  assert.match(gate,/github\.event_name == 'workflow_dispatch' && inputs\.native_gate_only/);
  assert.ok(gate.includes('uses: ./.github/workflows/'+workflow+'.yml'));
  assert.match(gate,/release_gate: true/);
  assert.match(gate,/CLOUDFLARE_API_TOKEN: \$\{\{ secrets\.CLOUDFLARE_API_TOKEN \}\}/);
  assert.doesNotMatch(gate,/secrets: inherit|PRODUCTION_SIGNING_KEY|continue-on-error/);
 }
 const publish=job(release,'crx-publish');
 assert.match(publish,/needs: \[preflight, validate-release, crx-package, native-windows, native-macos\]/);
 assert.match(publish,/if: success\(\) &&/);
 for(const platform of ['windows','macos'])assert.ok(publish.includes("needs.native-"+platform+".result == 'success'"));
 assert.match(publish,/needs\.preflight\.outputs\.crx_publish == 'true'/);
 assert.match(publish,/!inputs\.native_gate_only/);
 assert.match(job(release,'preflight'),/!inputs\.native_gate_only/);
 assert.match(release,/native_gate_only:\n\s+description:[^\n]+\n\s+type: boolean\n\s+default: false/);
});

for(const [platform,workflow,scope,results] of platforms){
 test(platform+' reusable release gate runs even when prerequisite jobs fail or skip, and fails closed',()=>{
  const yaml=read(workflow);
  assert.match(yaml,/^  workflow_call:/m);
  assert.match(yaml,/release_gate:\n\s+description:[^\n]+\n\s+type: boolean\n\s+default: false/);
  assert.match(yaml,/CLOUDFLARE_API_TOKEN:\n\s+required: true/);
  assert.match(job(yaml,'scope'),new RegExp('RELEASE_GATE: \\$\\{\\{ inputs.release_gate \\}\\}'));
  assert.ok(job(yaml,'scope').includes(scope+'=true'));
  const gate=job(yaml,'release-gate');
  assert.match(gate,/if: always\(\) && inputs\.release_gate/);
  assert.ok(gate.includes('REQUIRED: ${{ needs.scope.outputs.'+scope+' }}'));
  const shell=gate.match(/run: \|\n([\s\S]+)$/)?.[1];
  assert.ok(shell,'gate must check results in executable shell');
  const run=env=>spawnSync('bash',['-c',shell],{env:{...process.env,...env},encoding:'utf8'}).status;
  const ok={REQUIRED:'true',...Object.fromEntries(results.map(key=>[key,'success']))};
  assert.equal(run(ok),0);
  for(const key of results){
   for(const value of ['failure','skipped','cancelled',''])assert.notEqual(run({...ok,[key]:value}),0,key+' '+value);
  }
  for(const value of ['false',''])assert.notEqual(run({...ok,REQUIRED:value}),0);
  assert.doesNotMatch(yaml,/ORNA_CRX_PRODUCTION_SIGNING_KEY|continue-on-error:\s*true|pull_request_target:/);
 });
}
test('both native release workflows require Chrome and Edge on every new release',()=>{
 for(const workflow of ['crx-acceptance','crx-windows-acceptance']){
  const yaml=read(workflow);
  assert.match(yaml,/browser: \[edge, chrome\]/);
  assert.doesNotMatch(yaml,/inputs\.release_gate && '\["edge"\]'/);
 }
});
