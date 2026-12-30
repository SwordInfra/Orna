import test from 'node:test';
import assert from 'node:assert/strict';
import {cloudReaderUrl,cloudReaderKey,createCloudReaderHandoffs} from '../src/reader/route.mjs';
import {describeRecordUrl} from '../src/core.mjs';

test('a private PDF has a canonical HTTPS address without access tokens or session data',()=>{
 const key='A-z_0'+'A'.repeat(38),url='https://swordlab.dev/orna/pdf/'+key+'.pdf';
 assert.equal(cloudReaderUrl(key),url);
 assert.equal(cloudReaderKey(url),key);
 assert.equal(cloudReaderKey(url+'#page=9'),key);
 assert.equal(describeRecordUrl(url),null);
 for(const invalid of [url+'?token=a',url.replace(key,key+'b'),url.replace('.pdf',''),url.replace('://','://user@')]){
  assert.equal(cloudReaderKey(invalid),null);
  assert.equal(describeRecordUrl(invalid),null);
 }
 for(const other of [url.replace('https','http'),url.replace('.dev/','.dev.evil/'),url.replace('.dev/','.dev:333/'),null,'about:blank'])assert.equal(cloudReaderKey(other),null);
 assert.throws(()=>cloudReaderUrl('../untrusted'));
});
test('a one-use ticket is bound to a record incarnation and expires on timeout or reset',()=>{
 let now=1000;const handoffs=createCloudReaderHandoffs(()=>now);
 const book={id:'record',firstOpenedAt:25},source={url:'signed'};
 assert.equal(handoffs.pending('key'),false);
 handoffs.put('key',book,source);
 assert.equal(handoffs.take('key',{...book,firstOpenedAt:26}),null);
 assert.equal(handoffs.take('key',{...book,id:'other'}),null);
 assert.equal(handoffs.pending('key'),true);
 assert.equal(handoffs.take('key',book),source);
 assert.equal(handoffs.pending('key'),false);
 assert.equal(handoffs.take('key',book),null);
 assert.equal(handoffs.id('key'),book.id);
 handoffs.put('key',book,source);now+=31000;
 assert.equal(handoffs.pending('key'),false);
 assert.equal(handoffs.take('key',book),null);
 handoffs.clear();assert.equal(handoffs.id('key'),undefined);
});
