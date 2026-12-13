import test from 'node:test';
import assert from 'node:assert/strict';
import {readerPolicyFromSettings,readerEnabled,matchingReaderSource} from '../src/reader/policy.mjs';
const now=1700000000000;
test('server entitlement and preference are independent, Chrome ignores saved off',()=>{
  const p=readerPolicyFromSettings({reader_enabled:false,reader_entitled_until:now+10000},now);
  assert.equal(readerEnabled(p,'chrome',now),true);
  assert.equal(readerEnabled(p,'edge',now),false);
  assert.equal(readerEnabled({...p,enabled:true},'edge',now),true);
  assert.equal(readerEnabled(p,'chrome',now+10000),false);
  assert.equal(readerEnabled(null,'chrome',now),false);
});
test('missing, malformed or expired fields fail closed; offline use is bounded',()=>{
  for(const remote of [{},{reader_enabled:true},{reader_enabled:'true',reader_entitled_until:now+1},{reader_enabled:true,reader_entitled_until:now}])assert.equal(readerPolicyFromSettings(remote,now),null);
  const p=readerPolicyFromSettings({reader_enabled:true,reader_entitled_until:now+86400000},now);
  assert.ok(p.validUntil<now+86400000);
  assert.equal(readerEnabled(p,'edge',p.validUntil),false);
});
test('progress sender source must match exact current PDF navigation, ignoring only fragment',()=>{
  assert.equal(matchingReaderSource('https://example.test/book.pdf?key=a#page=3','https://example.test/book.pdf?key=a#page=5'),true);
  assert.equal(matchingReaderSource('https://example.test/book.pdf?key=a','https://example.test/book.pdf?key=b'),false);
  assert.equal(matchingReaderSource('file:///tmp/book.pdf#page=7','file:///tmp/book.pdf'),true);
  assert.equal(matchingReaderSource('javascript:alert(1)','javascript:alert(1)'),false);
  assert.equal(matchingReaderSource('https://example.test/a','https://example.test/b'),false);
});

import {readerProgress,trackedReaderBook} from '../src/reader/progress.mjs';
test('direct Reader progress never creates records or follows an unrelated source',()=>{
  const saved={id:'a',tracked:true,kind:'pdf',url:'https://example.test/book.pdf'};
  assert.equal(trackedReaderBook([saved],'https://example.test/book.pdf#page=7'),saved);
  assert.equal(trackedReaderBook([saved],'https://example.test/another.pdf'),null);
  assert.equal(trackedReaderBook([{...saved,kind:'web'}],saved.url),null);
});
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
