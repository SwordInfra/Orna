import test from 'node:test';
import assert from 'node:assert/strict';
import { releaseDecision } from '../scripts/release-version.mjs';

test('release only new versions, including retries after failed releases',()=>{
  assert.equal(releaseDecision('0.0.2','0.0.1'),'publish');
  assert.equal(releaseDecision('0.0.2',null),'publish');
  assert.equal(releaseDecision('0.0.2','0.0.2'),'skip');
  assert.equal(releaseDecision('0.0.10','0.0.9'),'publish');
  assert.equal(releaseDecision('0.0.1','0.0.2'),'stale');
  assert.throws(()=>releaseDecision('invalid','0.0.1'));
  assert.equal(releaseDecision('1.2','1.2.0'),'skip');
});
