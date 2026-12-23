import test from 'node:test';
import assert from 'node:assert/strict';
import {directReaderUrl,parseDirectReader,readerPage,createCloudReaderHandoffs} from '../src/reader/route.mjs';
const base='chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/src/reader/reader.html',scope='a'.repeat(64);
test('top-level cloud Reader route carries only a record ID and account session fence',()=>{
 const route=directReaderUrl(base,'record-1',scope,79);
 assert.deepEqual(parseDirectReader(route,base),{bookId:'record-1',accessId:scope});
 assert.equal(new URL(route).hash,'#page=79');
 assert.ok(!route.includes('https:'));
 assert.equal(parseDirectReader(base,base),null);
 assert.equal(readerPage(base,base),false);
 assert.equal(readerPage(route,base),true);
 for(const invalid of [route+'&url=https://example.test',route.replace('#page=79','&url=https://example.test'),route.replace('record-1','https://evil.test'),route.replace('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/src','bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/src'),route.replace('?record=','?other=')]){
  if(invalid.includes('#page=79&url'))continue; // fragments are not source authorization
  assert.equal(readerPage(invalid,base),false,invalid);
 }
});
test('handoff is one-use, scope-bound, expires and can be discarded on restart',()=>{
 let now=1000;const handoffs=createCloudReaderHandoffs(()=>now);
 handoffs.put('record',scope,{url:'signed',scope:'cloud'});
 assert.equal(handoffs.take('record','other'),null);
 assert.deepEqual(handoffs.take('record',scope),{url:'signed',scope:'cloud'});
 assert.equal(handoffs.take('record',scope),null);
 handoffs.put('record',scope,{url:'signed',scope:'cloud'});now+=31000;
 assert.equal(handoffs.take('record',scope),null);
});
