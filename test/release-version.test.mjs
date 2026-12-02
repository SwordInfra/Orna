import test from 'node:test';
import assert from 'node:assert/strict';
import { releaseDecision, publishedVersion } from '../scripts/release-version.mjs';

const latest = (version) => ({success:true,result:[{key:'orna/macos/latest.dmg',size:123,http_metadata:{contentDisposition:'attachment; filename=Orna-Installer-'+version+'.dmg'}}]});
test('read the actual published version rather than Git history',()=>{
  assert.equal(publishedVersion(latest('0.0.1')),'0.0.1');
  const named=latest('1.2.3');named.result[0].http_metadata.contentDisposition='attachment; filename=Orna-Installer-macOS-1.2.3.dmg';
  assert.equal(publishedVersion(named),'1.2.3');
  named.result[0].http_metadata.contentDisposition='attachment; filename=Orna-Installer-Windows-1.2.3.dmg';
  assert.throws(()=>publishedVersion(named));
  assert.equal(publishedVersion({success:true,result:[]}),null);
  assert.equal(publishedVersion({success:true,result:[{key:'orna/macos/latest.dmg.sha256'}]}),null);
  assert.throws(()=>publishedVersion({success:false,result:null}));
  assert.throws(()=>publishedVersion({success:true,result:[{key:'orna/macos/latest.dmg',size:123}]}));
});
test('release only new versions, including retries after failed releases',()=>{
  assert.equal(releaseDecision('0.0.2','0.0.1'),'publish');
  assert.equal(releaseDecision('0.0.2',null),'publish');
  assert.equal(releaseDecision('0.0.2','0.0.2'),'skip');
  assert.equal(releaseDecision('0.0.10','0.0.9'),'publish');
  assert.equal(releaseDecision('0.0.1','0.0.2'),'stale');
  assert.throws(()=>releaseDecision('invalid','0.0.1'));
  assert.equal(releaseDecision('1.2','1.2.0'),'skip');
});
