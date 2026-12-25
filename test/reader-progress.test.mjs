import test from 'node:test';
import assert from 'node:assert/strict';
import {readerProgress} from '../src/reader/progress.mjs';
const now=1700000000000;
test('direct page observations replace only the portable progress, even after a backward turn',()=>{
  const book={id:'a',tracked:true,kind:'pdf',readingStatus:'finished',progress:{version:2,page:7,updatedAt:now,operationAt:now}};
  assert.equal(readerProgress(book,2,now-1,now+100),book);
  assert.equal(readerProgress(book,0,now+1,now+100),book);
  const next=readerProgress(book,4,now+1,now+100);
  assert.deepEqual(next,{...book,progress:{version:2,page:4,updatedAt:now+1,operationAt:now+1}});
  assert.equal(book.progress.page,7);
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
