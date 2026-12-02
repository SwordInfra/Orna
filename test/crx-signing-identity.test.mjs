import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

const key=execFileSync('openssl',['genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:2048'],{stdio:['ignore','pipe','ignore']});
const publicKey=execFileSync('openssl',['pkey','-pubout','-outform','DER'],{input:key,stdio:['pipe','pipe','ignore']});
const id=[...createHash('sha256').update(publicKey).digest('hex').slice(0,32)].map(c=>String.fromCharCode(97+parseInt(c,16))).join('');
const env={...process.env,ORNA_CRX_SIGNING_KEY:key.toString(),ORNA_CRX_PUBLIC_KEY:publicKey.toString('base64'),ORNA_CRX_EXTENSION_ID:id};
const check=overrides=>spawnSync('python3',['scripts/verify-crx-signing-identity.py'],{env:{...env,...overrides},encoding:'utf8'});
test('production identity verification succeeds only for a matching private key and pinned ID',()=>{
 const result=check({});
 assert.equal(result.status,0,result.stderr);
 assert.match(result.stdout,/Signing identity verified/);
 assert.doesNotMatch(result.stdout+result.stderr,/PRIVATE KEY/);
 for(const overrides of [{ORNA_CRX_SIGNING_KEY:''},{ORNA_CRX_SIGNING_KEY:'invalid'},{ORNA_CRX_SIGNING_KEY:execFileSync('openssl',['genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:2048'],{stdio:['ignore','pipe','ignore']}).toString()},{ORNA_CRX_EXTENSION_ID:'a'.repeat(32)}]){
  const rejected=check(overrides);
  assert.notEqual(rejected.status,0);
  assert.doesNotMatch(rejected.stdout+rejected.stderr,/PRIVATE KEY/);
  assert.doesNotMatch(rejected.stdout,/Signing identity verified/);
 }
});
test('both production signing paths bind to the main-only environment and never use the legacy repository secret',()=>{
 const release=readFileSync('.github/workflows/extension-release.yml','utf8');
 const publish=release.split('\n  crx-publish:\n')[1];
 const verify=readFileSync('.github/workflows/crx-signing-identity.yml','utf8');
 for(const job of [publish,verify]){
  assert.match(job,/environment: orna-production/);
  assert.match(job,/github\.ref == 'refs\/heads\/main'/);
  assert.match(job,/ORNA_CRX_SIGNING_KEY: \$\{\{ secrets\.ORNA_CRX_PRODUCTION_SIGNING_KEY \}\}/);
  assert.doesNotMatch(job,/secrets\.ORNA_CRX_SIGNING_KEY\b/);
 }
 assert.match(verify,/workflow_dispatch:/);
 assert.doesNotMatch(verify,/upload-artifact|--publish|CLOUDFLARE_API_TOKEN|pull_request_target/);
 assert.doesNotMatch(release,/secrets\.ORNA_CRX_SIGNING_KEY\b/);
});
