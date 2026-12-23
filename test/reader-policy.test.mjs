import test from 'node:test';
import assert from 'node:assert/strict';
import {readerPolicyFromSettings,readerEnabled} from '../src/reader/policy.mjs';
const now=1700000000000;
test('Reader is always enabled in Chrome; Edge follows a valid boolean preference for every plan',()=>{
  for(const expiry of [undefined,null,now-1,now+10000]){
    const p=readerPolicyFromSettings({reader_enabled:false,reader_entitled_until:expiry},now);
    assert.deepEqual(p,{enabled:false});
    assert.equal(readerEnabled(p,'chrome',now),true);
    assert.equal(readerEnabled(p,'edge',now),false);
    assert.equal(readerEnabled(readerPolicyFromSettings({reader_enabled:true,reader_entitled_until:expiry}),'edge',now),true);
  }
  assert.equal(readerEnabled(null,'chrome',now),true);
  assert.equal(readerEnabled(null,'edge',now),false);
  assert.equal(readerEnabled({enabled:true},'other',now),false);
});
test('malformed Edge preferences fail closed; valid offline preferences do not expire with subscription',()=>{
  for(const remote of [{},{reader_enabled:'true'},null])assert.equal(readerPolicyFromSettings(remote),null);
  assert.equal(readerEnabled(readerPolicyFromSettings({reader_enabled:true}),'edge',now+86400000),true);
});
import {readerProgress} from '../src/reader/progress.mjs';
test('direct page observations use portable v2 and fence old native samples',()=>{
  const book={id:'a',tracked:true,progress:{version:2,page:7,updatedAt:now,operationAt:now},nativeProgressSample:{page:7,stamp:1}};
  assert.equal(readerProgress(book,2,now-1,now+100),book);
  assert.equal(readerProgress(book,0,now+1,now+100),book);
  const next=readerProgress(book,4,now+1,now+100);
  assert.equal(next.progress.page,4);
  assert.equal(next.progress.operationAt,now+1);
  assert.equal(next.nativeProgressRestore,'pending');
  assert.equal(next.nativeProgressSample,undefined);
});


test('a fresh observation on the same saved page advances operation time, but retries and stale observations do not',()=>{
  const book={id:'a',tracked:true,kind:'pdf',progress:{version:2,page:7,updatedAt:now,operationAt:now}};
  const next=readerProgress(book,7,now+1,now+100);
  assert.equal(next.progress.page,7);
  assert.equal(next.progress.operationAt,now+1);
  assert.equal(next.progress.updatedAt,now+1);
  assert.equal(readerProgress(next,7,now+1,now+100),next);
  assert.equal(readerProgress(next,6,now+1,now+100),next);
  assert.equal(readerProgress(next,6,now,now+100),next);
});
