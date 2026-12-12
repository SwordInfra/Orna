import test from 'node:test';
import assert from 'node:assert/strict';
import {pageProgress, validPage} from '../src/pdf-progress.mjs';

test('page bounds reject invalid native observations',()=>{
  assert.equal(validPage(10000000),true);
  for(const p of [0,1.5,NaN,'2'])assert.equal(validPage(p),false);
});

test('page capture keeps detailed progress on same page and uses monotonic safe timestamps on page change',()=>{
  const v1={version:1,page:4,offset:.2,zoom:1,pageCount:20,updatedAt:100};
  assert.equal(pageProgress(v1,4,50),v1);
  assert.deepEqual(pageProgress(v1,2,50),{version:2,page:2,updatedAt:101,operationAt:50});
  assert.deepEqual(pageProgress({version:2,page:4,updatedAt:Number.MAX_SAFE_INTEGER},2,50),{version:2,page:2,updatedAt:Number.MAX_SAFE_INTEGER,operationAt:50});
  assert.throws(()=>pageProgress(v1,0,50));
});
