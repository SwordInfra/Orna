import test from 'node:test';
import assert from 'node:assert/strict';
import {verdict} from './safari-native-result.mjs';
const keys=['nativeBackground','originalPath','tabClosed','readWhileOpen','readAfterClose','readNeverOpened','coverAndPageCount','uploadAfterClose','retryMissingFile','disabledUpload'];
const complete=()=>({completed:true,checks:Object.fromEntries(keys.map(key=>[key,{ok:true}]))});
test('native Safari gate never treats installation or missing evidence as a product result',()=>{
  assert.equal(verdict({completed:false,checks:{}}),'blocked');
  assert.equal(verdict({completed:true,checks:{}}),'blocked');
  const r=complete();r.checks.readAfterClose={ok:false,error:'local_file_read_failed'};r.checks.readNeverOpened={ok:false,error:'local_file_read_failed'};
  assert.equal(verdict(r),'path-only-failed');r.checks.tabClosed.ok=false;assert.equal(verdict(r),'failed');
  assert.equal(verdict(complete()),'pass');delete r.checks.coverAndPageCount;assert.notEqual(verdict(r),'pass');
});
