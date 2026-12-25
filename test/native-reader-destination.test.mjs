import test from 'node:test';
import assert from 'node:assert/strict';
import {edgePdfRecordId, sampleReaderDestination,prepareReaderHandoff,applyNativeProgress} from './legacy-native/native-progress.mjs';
const book={id:'a',tracked:true,kind:'pdf',type:'local',url:'file:///tmp/source.pdf',progress:{version:2,page:7,updatedAt:1},nativeProgressRestore:'pending'};
const signed='https://example.test/archive.pdf?X-Amz-Signature=fixture';
const key=edgePdfRecordId(signed),source=edgePdfRecordId(book.url);
const alias={path:'https://example.test/archive.pdf',nativeKey:key,scope:'test'};
const refreshed={sampled:true,samples:new Map([[source,{page:7,stamp:1}]]),sampledKeys:new Set([source])};
test('known absent destination permits first actual changed page, but not initialization page 1',async()=>{
  const adapter={recordKey:edgePdfRecordId,discover:async()=> 'verified-db',read:async(db,keys)=>{assert.equal(db,'verified-db');assert.deepEqual([...keys],[key]);return new Map();}};
  const sampled=await sampleReaderDestination(adapter,book,signed,refreshed);
  assert.equal(refreshed.sampledKeys.has(key),false);
  const armed=prepareReaderHandoff(book,signed,alias,sampled.samples,sampled.sampled,sampled.sampledKeys);
  assert.equal(armed.nativeProgressSample,null);
  assert.equal(applyNativeProgress([armed],new Map([[key,{page:1,stamp:2}]]))[0].progress.page,7);
  assert.equal(applyNativeProgress([armed],new Map([[key,{page:3,stamp:3}]]))[0].progress.page,3);
});
test('existing destination row is a baseline; failure never fabricates absence',async()=>{
  const row={page:3,stamp:5};
  const adapter={recordKey:edgePdfRecordId,discover:async()=> 'verified-db',read:async()=>new Map([[key,row]])};
  const sampled=await sampleReaderDestination(adapter,book,signed,refreshed);
  const armed=prepareReaderHandoff(book,signed,alias,sampled.samples,sampled.sampled,sampled.sampledKeys);
  assert.equal(applyNativeProgress([armed],new Map([[key,row]]))[0].progress.page,7);
  assert.equal(applyNativeProgress([armed],new Map([[key,{page:3,stamp:6}]]))[0].progress.page,3);
  const failed=await sampleReaderDestination({...adapter,read:async()=>{throw Error('unavailable');}},book,signed,refreshed);
  assert.equal(failed,refreshed);
  const unknown=prepareReaderHandoff(book,signed,alias,failed.samples,failed.sampled,failed.sampledKeys);
  assert.equal(unknown.nativeProgressSample,undefined);
  assert.equal(applyNativeProgress([unknown],new Map([[key,row]]))[0].progress.page,7);
});

test('verified missing signed reader row after opening establishes baseline for first real turn',()=>{
  const armed=prepareReaderHandoff(book,signed,alias,refreshed.samples,refreshed.sampled,refreshed.sampledKeys);
  assert.equal(armed.nativeProgressSample,undefined);
  const afterOpen=applyNativeProgress([armed],new Map(),2,new Set([key,source]))[0];
  assert.equal(afterOpen.nativeProgressSample,null);
  assert.equal(afterOpen.progress.page,7);
  assert.equal(afterOpen.nativeProgressRestore,'armed');
  const afterTurn=applyNativeProgress([afterOpen],new Map([[key,{page:3,stamp:3}]]),4,new Set([key,source]))[0];
  assert.equal(afterTurn.progress.page,3);
  assert.equal(afterTurn.nativeProgressRestore,undefined);
});
test('partial samples and ambiguous keys never establish absent destination baseline',()=>{
  const armed=prepareReaderHandoff(book,signed,alias,refreshed.samples,refreshed.sampled,refreshed.sampledKeys);
  assert.equal(applyNativeProgress([armed],new Map(),2,new Set([source]))[0].nativeProgressSample,undefined);
  assert.equal(applyNativeProgress([armed],new Map(),2)[0].nativeProgressSample,undefined);
  assert.equal(applyNativeProgress([armed,{...armed,id:'other'}],new Map(),2,new Set([key]))[0].nativeProgressSample,undefined);
  const known={...armed,nativeProgressSample:{page:3,stamp:5}};
  assert.deepEqual(applyNativeProgress([known],new Map(),2,new Set([key]))[0],known);
});
