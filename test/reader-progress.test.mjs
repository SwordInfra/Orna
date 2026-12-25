import test from 'node:test';
import assert from 'node:assert/strict';
import {readerProgress} from '../src/reader/progress.mjs';
const now=1700000000000;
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
