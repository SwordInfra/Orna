import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {verifyLibraryStorage,verifyLocalPdfStorage} from './library-storage-evidence.mjs';
import {assertScenarioSettings} from './production-cloud-auth.mjs';
import {verifyUpgradeRetention} from './upgrade-retention-evidence.mjs';
import {verifyCloudUpgradePair} from './cloud-upgrade-evidence.mjs';
const [dir,mode,pair='edge',scenario='progress',direction='edge_to_chrome']=process.argv.slice(2);
assert.ok(['progress','library_storage','local_pdf_storage','cloud_upgrade','off_upgrade'].includes(scenario));
assert.ok(['edge','mixed'].includes(pair));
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
if(pair==='mixed'){
  assert.match(a.edge,/^Microsoft Edge /,'Runner A must use Microsoft Edge');
  assert.match(b.browser,/^Google Chrome /,'Runner B must use Google Chrome');
  assert.match(a.commit,/^[0-9a-f]{40}$/);
  assert.equal(a.commit,b.commit,'same release source commit required');
}
// Hosted VMs may share a default hostname. The kernel boot ID is per boot;
// the two GitHub-hosted matrix jobs have independently provisioned VMs.
console.log('Host labels:',a.host===b.host?'same default hostname':'different hostnames');
if(mode==='production'){
  assert.match(a.account,/^[0-9a-f]{64}$/);
  assert.equal(a.account,b.account);
  for(const r of [a,b])assertScenarioSettings(scenario,r.settings);
  assert.deepEqual(a.settings,b.settings,'both runners must use the same settings revision');
  if(scenario==='off_upgrade'){
    assert.equal(pair,'mixed');
    for(const r of [a,b]){
      assert.equal(r.scenario,'off_upgrade');
      const {before,after,restarted}=r.offUpgrade;
      verifyUpgradeRetention(before,after,r.version,{signedInOff:true});
      verifyUpgradeRetention(before,restarted,r.version,{signedInOff:true});
      assert.equal(before.off.account,r.account);
      assert.ok(r.cases.some(c=>c.name.endsWith('restart retained native page 7')));
    }
    assert.deepEqual(a.offUpgrade.before.off.settings,b.offUpgrade.before.off.settings);
    assert.ok(a.offUpgrade.before.books.every(x=>!b.offUpgrade.before.books.some(y=>y.url===x.url)),'Off fixtures must remain device-local');
    console.log('PASS: independent hosts, original login retained, settings remain Off and device-local records survive upgrade and restart');
  }else if(scenario==='local_pdf_storage'||scenario==='cloud_upgrade'){
    assert.equal(pair,'mixed');verifyLocalPdfStorage(a,b,direction);
    if(scenario==='cloud_upgrade')verifyCloudUpgradePair(a,b,direction);
    console.log('PASS: independent hosts, missing local source, R2 integrity, shared ID and native local progress round trip');
  }else if(scenario==='library_storage'){
    assert.equal(pair,'mixed');
    verifyLibraryStorage(a,b,direction);
    console.log('PASS: independent hosts, catalog restore, R2 integrity and reverse metadata sync');
  }else{
  assert.deepEqual(a.first,b.first);assert.deepEqual(a.reverse,b.reverse);
  assert.equal(a.first.page,7);assert.equal(a.reverse.page,3);
  assert.equal(a.first.revision,1);assert.ok(a.reverse.revision>a.first.revision);
  assert.notEqual(a.first.deviceId,a.reverse.deviceId);
  assert.ok(a.cases.some(c=>c.name==='A restores B page 3 from production'));
  assert.ok(b.cases.some(c=>c.name==='B restores A page 7 from production'));
  if(pair==='mixed'){
    assert.ok(b.cases.some(c=>c.name==='Chrome actual scroll updates shared Orna record without another gesture'&&c.initial===7&&c.page===3));
    assert.ok(b.cases.some(c=>c.name==='Chrome restart preserves login and restores page 3'));
  }
  console.log('PASS: independent hosts, production authenticated D1 round trip A7 → B7 → B3 → A3');
  }
}else{
  assert.ok(a.cases.some(c=>c.name==='native online PDF capture'));
  assert.ok(b.cases.some(c=>c.name==='native online PDF capture'));
  console.log('PASS: independent Linux hosts and real native PDF capture; NOT production sync acceptance');
}
