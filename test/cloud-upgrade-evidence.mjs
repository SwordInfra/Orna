import assert from 'node:assert/strict';
import {releaseDecision} from '../scripts/release-version.mjs';
const newer=(next,current)=>releaseDecision(next,current)==='publish';
export function verifyCloudUpgrade(before,after,version){
  assert.ok(newer(version,before.version));
  assert.equal(after.version,version);
  assert.equal(after.reloadAttempt,before.version+'->'+version);
  for(const key of ['extensionId','account','device','credential']){assert.ok(before[key]);assert.equal(after[key],before[key],key);}
  assert.equal(before.settings.sync_mode,'orna_cloud');
  assert.equal(before.settings.sync_local_pdfs,true);
  assert.equal(before.record.count,1);
  assert.equal(before.record.page,7);
  assert.equal(before.record.status,'reading');
  assert.ok(before.record.category);
  assert.equal(before.archive.pageCount,12);
  for(const key of ['identity','sha256','coverId','coverHash'])assert.ok(before.archive[key]);
  assert.ok(before.archive.bytes>0);
  assert.equal(before.remote.page,7);
  for(const key of ['settings','record','archive','remote'])assert.deepEqual(after[key],before[key],key+' changed during upgrade');
}
export function verifyCloudUpgradePair(a,b,direction){
  for(const r of [a,b]){
    verifyCloudUpgrade(r.upgrade.before,r.upgrade.after,r.version);
    verifyCloudUpgrade(r.upgrade.before,r.upgrade.restarted,r.version);
    assert.deepEqual(r.upgrade.before.remote,r.first);
    assert.equal(r.reverse.page,3);
    assert.ok(r.reverse.revision>r.first.revision);
  }
  assert.notEqual(a.upgrade.before.device,b.upgrade.before.device);
  const [source,target]=direction==='edge_to_chrome'?[a,b]:[b,a];
  assert.equal(source.upgrade.before.device,source.first.deviceId);
  assert.equal(target.upgrade.before.device,target.reverse.deviceId);
  assert.deepEqual(a.upgrade.before.archive,b.upgrade.before.archive);
  assert.deepEqual(a.upgrade.before.settings,b.upgrade.before.settings);
}
