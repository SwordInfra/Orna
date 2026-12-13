import test from 'node:test';
import assert from 'node:assert/strict';
import {ensureSchema, createSchemaRunner, SCHEMA_KEY, JOURNAL_KEY} from '../src/data-schema.mjs';
import {identity} from '../src/record-store.mjs';

function fixture(data={}, failAt=0){
  let writes=0;
  const storage={
    async get(){return structuredClone(data);},
    async set(patch){if(++writes===failAt)throw Error('interrupted');Object.assign(data,structuredClone(patch));},
    async remove(key){delete data[key];}
  };
  return {data,storage,get writes(){return writes;}};
}
const book={id:'a',url:'file:///tmp/a.pdf',type:'local',kind:'pdf',tracked:true,progress:{page:7},readingSeconds:31};
test('fresh install initializes V1 once across concurrent callers',async()=>{
  const f=fixture();
  await Promise.all([ensureSchema(f.storage),ensureSchema(f.storage)]);
  assert.equal(f.data[SCHEMA_KEY],1);
  assert.equal(f.writes,1);
  await ensureSchema(f.storage);
  assert.equal(f.writes,1);
});
test('recognizes unversioned split records without touching user data',async()=>{
  const original={bookIndex:[identity(book)],'book:a':book,shelves:[{id:'reading',name:'Reading'}],ornaCloudProgressV1:{known:{a:{page:7}}}};
  const f=fixture(structuredClone(original));
  await ensureSchema(f.storage);
  assert.deepEqual(f.data,{...original,[SCHEMA_KEY]:1});
});
test('rejects legacy arrays, orphan records, index mismatch, malformed and newer markers without writes',async()=>{
  for(const data of [{books:[book]},{'book:a':book},{bookIndex:[identity(book)]},{bookIndex:[{...identity(book),url:'https://example.com/a.pdf'}],'book:a':book},{[SCHEMA_KEY]:'1'},{[SCHEMA_KEY]:2}]){
    const f=fixture(structuredClone(data));
    await assert.rejects(ensureSchema(f.storage));
    assert.deepEqual(f.data,data);
    assert.equal(f.writes,0);
  }
});
test('tolerates cleanup tombstones left by interrupted record deletion',async()=>{
  const f=fixture({bookIndex:[],'book:a':null});
  await ensureSchema(f.storage);
  assert.equal(f.data[SCHEMA_KEY],1);
  assert.equal(f.data['book:a'],null);
});
test('synthetic multi-hop migration recovers from interruption before every durable write',async()=>{
  const migrations=new Map([[1,{prepare:d=>({counter:(d.counter||0)+1}),validate:d=>assert.equal(d.counter,1)}],[2,{prepare:d=>({counter:d.counter+1}),validate:d=>assert.equal(d.counter,2)}]]);
  for(let failAt=1;failAt<=6;failAt++){
    const f=fixture({[SCHEMA_KEY]:1},failAt);
    const run=createSchemaRunner({current:3,migrations});
    await assert.rejects(run(f.storage));
    await run(f.storage);
    assert.deepEqual(f.data,{[SCHEMA_KEY]:3,counter:2});
  }
});
test('failed validation never advances marker or deletes original data',async()=>{
  const f=fixture({[SCHEMA_KEY]:1,'book:a':null});
  const run=createSchemaRunner({current:2,migrations:new Map([[1,{prepare:()=>({counter:1}),validate:()=>{throw Error('invalid');}}]])});
  await assert.rejects(run(f.storage));
  assert.equal(f.data[SCHEMA_KEY],1);
  assert.equal(f.data['book:a'],null);
  assert.equal(f.data[JOURNAL_KEY],undefined);
});

test('frozen V1 fixture retains all identities, settings, progress and pending cloud changes',async()=>{
  const {readFile}=await import('node:fs/promises');
  const data=JSON.parse(await readFile(new URL('./fixtures/schema/v1-unversioned.json',import.meta.url),'utf8'));
  const before=structuredClone(data),f=fixture(data);
  await ensureSchema(f.storage);
  assert.deepEqual(data,{...before,[SCHEMA_KEY]:1});
  // A different worker instance revalidates the same schema, with no writes.
  const restarted=fixture(structuredClone(data));
  await ensureSchema(restarted.storage);
  assert.deepEqual(restarted.data,data);
  assert.equal(restarted.writes,0);
});
test('a previously committed migration survives interruption during journal cleanup',async()=>{
  const step={prepare:()=>({counter:1}),validate:d=>assert.equal(d.counter,1)};
  const f=fixture({[SCHEMA_KEY]:2,[JOURNAL_KEY]:null,counter:1});
  await createSchemaRunner({current:2,migrations:new Map([[1,step]])})(f.storage);
  assert.deepEqual(f.data,{[SCHEMA_KEY]:2,counter:1});
});

test('V1 validates current data, ignoring unrelated fields regardless of their shape',async()=>{
  const original={
    bookIndex:[identity(book)],'book:a':book,
    retiredFeatureState:'obsolete',
    ornaDirectReloadBudget:42,
    ornaNativeUpdateState:['unused'],
    extraDiagnostic:{arbitrary:true}
  };
  const f=fixture(structuredClone(original));
  await ensureSchema(f.storage);
  assert.deepEqual(f.data,{...original,[SCHEMA_KEY]:1});
  const restarted=fixture(structuredClone(f.data));
  await ensureSchema(restarted.storage);
  assert.equal(restarted.writes,0);
});
test('unknown-only data is not assumed to match the current layout',async()=>{
  const f=fixture({unexpectedLayout:{records:[book]}});
  await assert.rejects(ensureSchema(f.storage),/unknown unversioned layout/);
  assert.equal(f.writes,0);
});
test('malformed current data still fails even alongside unrelated fields',async()=>{
  for(const malformed of [
    {bookIndex:[identity(book)]},
    {bookIndex:[],shelves:'invalid'},
    {bookIndex:[],ornaCloudLibraryV1:[]},
    {bookIndex:[],books:[book]}
  ]){
    const original={...malformed,retiredFeatureState:'obsolete'};
    const f=fixture(structuredClone(original));
    await assert.rejects(ensureSchema(f.storage));
    assert.deepEqual(f.data,original);
    assert.equal(f.writes,0);
  }
});

test('current schema startup enumerates keys without reading account partition payloads',async()=>{
 const data={ [SCHEMA_KEY]:1,ornaAccountLibraryLayoutV1:{version:1},
  'ornaLibrary:account%3AA:book:secret':{title:'Private'},'ornaLibrary:guest:book:guest':{title:'Guest'} };
 const reads=[];
 const storage={
  getKeys:async()=>Object.keys(data),
  get:async keys=>{reads.push(keys);return structuredClone(keys===null?data:Object.fromEntries((Array.isArray(keys)?keys:[keys]).filter(k=>Object.hasOwn(data,k)).map(k=>[k,data[k]])));},
  set:async patch=>Object.assign(data,patch),
  remove:async keys=>{for(const key of Array.isArray(keys)?keys:[keys])delete data[key];}
 };
 assert.equal(await createSchemaRunner()(storage),1);
 assert.ok(reads.length);
 assert.ok(reads.every(keys=>keys!==null&&!keys.some(key=>key.startsWith('ornaLibrary:'))));
});
