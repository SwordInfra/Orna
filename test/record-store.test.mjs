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

test('library snapshot only rereads changed or newly indexed records',async()=>{
  const {createLibrarySnapshotReader}=await import('../src/record-store.mjs');
  const {store,data,reads}=fixture();
  const a={id:'a',tracked:true,url:'https://test/a.pdf',title:'A'},b={id:'b',tracked:true,url:'https://test/b.pdf',title:'B'};
  await store.replace([a,b],{shelves:[]});
  const reader=createLibrarySnapshotReader(store);
  const first=await reader.read(['shelves']);
  reads.length=0;
  reader.invalidate({coverStatuses:{newValue:{a:{state:'ready'}}}});
  const metadata=await reader.read(['shelves'],{full:false});
  assert.deepEqual(reads,[[BOOK_INDEX,'shelves']]);
  assert.equal(metadata.books[0],first.books[0]);
  data[bookKey('a')]={...a,title:'Updated'};
  reader.invalidate({[bookKey('a')]:{}});
  reads.length=0;
  const changed=await reader.read(['shelves'],{full:false});
  assert.deepEqual(reads,[[BOOK_INDEX,'shelves'],[bookKey('a')]]);
  assert.equal(changed.books[0].title,'Updated');
  assert.equal(changed.books[1],first.books[1]);
  await store.replace([b,{id:'c',tracked:true,url:'https://test/c.pdf'}]);
  reader.invalidate({[BOOK_INDEX]:{},[bookKey('a')]:{},[bookKey('c')]:{}});
  reads.length=0;
  assert.deepEqual((await reader.read([],{full:false})).books.map(b=>b.id),['b','c']);
  assert.deepEqual(reads,[[BOOK_INDEX],[bookKey('c')]]);
  data[bookKey('b')]={...b,title:'Explicit refresh'};
  assert.equal((await reader.read()).books[0].title,'Explicit refresh');
});

test('snapshot serializes reads and preserves invalidations received during an in-flight read',async()=>{
  const {createLibrarySnapshotReader}=await import('../src/record-store.mjs');
  const {store,data}=fixture();
  const book={id:'a',tracked:true,url:'https://test/a.pdf',title:'Old'};
  await store.replace([book]);
  let unblock,entered;
  const gate=new Promise(r=>unblock=r),start=new Promise(r=>entered=r);
  const reader=createLibrarySnapshotReader({...store,getMany:async ids=>{
    const result=await store.getMany(ids);
    entered();await gate;return result;
  }});
  const first=reader.read();
  await start;
  data[bookKey('a')]={...book,title:'New'};
  reader.invalidate({[bookKey('a')]:{}});
  const second=reader.read([],{full:false});
  unblock();
  assert.equal((await first).books[0].title,'Old');
  assert.equal((await second).books[0].title,'New');
});

test('large library refresh reads only the invalidated book, including 10,000 records',async()=>{
  const {createLibrarySnapshotReader}=await import('../src/record-store.mjs');
  const {store,data,reads}=fixture();
  const books=Array.from({length:10000},(_,i)=>({id:'r'+i,tracked:true,url:'https://example.test/'+i,title:'Record '+i}));
  await store.replace(books);
  const reader=createLibrarySnapshotReader(store);
  assert.equal((await reader.read()).books.length,10000);
  data[bookKey('r123')]={...books[123],title:'Renamed'};
  reader.invalidate({[bookKey('r123')]:{}});
  reads.length=0;
  const result=await reader.read([],{full:false});
  assert.equal(result.books.length,10000);
  assert.equal(result.books[123].title,'Renamed');
  assert.deepEqual(reads,[[BOOK_INDEX],[bookKey('r123')]]);
});
