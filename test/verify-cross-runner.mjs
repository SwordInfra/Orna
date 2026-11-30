import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
const [dir,mode]=process.argv.slice(2);
const [a,b]=await Promise.all(['A','B'].map(async role=>JSON.parse(await readFile(join(dir,'cross-runner-'+role+'.json'),'utf8'))));
assert.equal(a.role,'A');assert.equal(b.role,'B');
for(const r of [a,b]){
  assert.equal(r.result,'passed');
  assert.equal(r.mode,mode);
  assert.match(r.boot,/^[0-9a-f]{64}$/);
  assert.match(r.host,/^[0-9a-f]{64}$/);
}
assert.equal(a.run,b.run);assert.equal(a.attempt,b.attempt);assert.equal(a.version,b.version);
assert.notEqual(a.boot,b.boot,'different Linux boot identities required');
// Hosted VMs may share a default hostname. The kernel boot ID is per boot;
// the two GitHub-hosted matrix jobs have independently provisioned VMs.
console.log('Host labels:',a.host===b.host?'same default hostname':'different hostnames');
function requireRestart(r,name,offline,page){
  const c=r.cases.find(c=>c.name===name&&(offline===undefined||c.offline===offline));
  assert.ok(c,'missing restart case: '+name+' on '+r.role);
  assert.ok(Number.isSafeInteger(c.previousPid)&&c.previousPid>0&&Number.isSafeInteger(c.newPid)&&c.newPid>0);
  assert.notEqual(c.previousPid,c.newPid,'browser process must change');
  if(page!==undefined)assert.equal(c.page,page);
  return c;
}
if(mode==='production'){
  assert.match(a.account,/^[0-9a-f]{64}$/);
  assert.equal(a.account,b.account);
  assert.deepEqual(a.first,b.first);assert.deepEqual(a.reverse,b.reverse);
  assert.equal(a.first.page,7);assert.equal(a.reverse.page,3);
  assert.equal(a.first.revision,1);assert.ok(a.reverse.revision>a.first.revision);
  assert.notEqual(a.first.deviceId,a.reverse.deviceId);
  assert.ok(a.cases.some(c=>c.name==='A restores B page 3 from production'));
  assert.ok(b.cases.some(c=>c.name==='B restores A page 7 from production'));
  requireRestart(a,'A restarts after B writes while A is stopped');
  requireRestart(b,'normal browser exit and restart',false,3);
  requireRestart(b,'forced browser exit and restart',false,3);
  requireRestart(b,'normal browser exit and restart',true,5);
  assert.ok(b.cases.some(c=>c.name==='offline native reading survives restart and reconnect'&&c.page===5&&c.revision===2));
  console.log('PASS: independent hosts, production D1 A7 → B7 → B3 → restarted A3, normal/crash/offline restart and reconnect');
}else{
  assert.ok(a.cases.some(c=>c.name==='native online PDF capture'));
  assert.ok(b.cases.some(c=>c.name==='native online PDF capture'));
  for(const r of [a,b]){
    requireRestart(r,'normal browser exit and restart',false,7);
    requireRestart(r,'forced browser exit and restart',false,7);
    requireRestart(r,'normal browser exit and restart',true,5);
    assert.ok(r.cases.some(c=>c.name==='offline native reading survives restart'&&c.page===5));
  }
  console.log('PASS: independent Linux hosts, native capture and normal/crash/offline restart; NOT production sync acceptance');
}
