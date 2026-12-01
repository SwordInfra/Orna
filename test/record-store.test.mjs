import test from 'node:test';
import assert from 'node:assert/strict';
import {createRecordStore,BOOK_INDEX,bookKey} from '../src/record-store.mjs';
function fixture(){
  const data={books:[{id:'legacy',tracked:true}]}, reads=[],writes=[];
  const storage={get:async keys=>{keys=Array.isArray(keys)?keys:[keys];reads.push(keys);return Object.fromEntries(keys.map(k=>[k,structuredClone(data[k])]));},set:async patch=>{writes.push(Object.keys(patch));Object.assign(data,structuredClone(patch));},remove:async keys=>{for(const k of keys)delete data[k];}};
  return {data,reads,writes,store:createRecordStore(storage)};
}
test('fresh store ignores legacy arrays; single record reads and writes never touch other records',async()=>{
  const {store,data,reads,writes}=fixture();
  assert.deepEqual((await store.list()).books,[]);
  const a={id:'a',tracked:true,url:'https://test/a.pdf',progress:{page:1}},b={id:'b',tracked:true,url:'https://test/b.pdf'};
  await store.replace([a,b],{shelves:[]});
  assert.deepEqual(data[bookKey('a')],a);assert.deepEqual(data[bookKey('b')],b);
  reads.length=writes.length=0;
  const prev=await store.get('a');
  await store.update({...prev,progress:{page:9}},prev);
  assert.deepEqual(reads,[[bookKey('a')]]);
  assert.deepEqual(writes,[[bookKey('a')]]);
  assert.equal((await store.get('a')).progress.page,9);
  assert.deepEqual(data[bookKey('b')],b);
  assert.equal(data[BOOK_INDEX].length,2);
});
test('batch changes preserve unchanged records, update identity index and remove deleted keys',async()=>{
  const {store,data,writes}=fixture();
  const a={id:'a',tracked:true,url:'https://test/a.pdf'},b={id:'b',tracked:true,url:'https://test/b.pdf'};
  await store.replace([a,b]);writes.length=0;
  await store.replace([{...a,title:'New'}]);
  assert.deepEqual(new Set(writes.flat()),new Set([BOOK_INDEX,bookKey('a'),bookKey('b')]));
  assert.equal(await store.get('b'),undefined);
  const prev=await store.get('a');
  await store.update({...prev,url:'https://test/new.pdf'},prev);
  assert.equal((await store.identities())[0].url,'https://test/new.pdf');
  assert.equal(data[bookKey('b')],undefined);
});
