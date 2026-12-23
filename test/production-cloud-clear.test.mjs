import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {assertDisposableLibrary,assertUnchangedStatus,assertClearedStatus,clearApproval} from './production-cloud-clear.mjs';

const fixture={
 format:'orna-cloud-metadata',schema_version:1,exported_at:'2026-12-13T00:00:00Z',
 catalog:[
  {key:'a'.repeat(43),payload:{kind:'record',source:'online_pdf',url:'https://mozilla.github.io/pdf.js/web/compressed.tracemonkey-pldi-09.pdf?orna-ci=123-1',local_id:null,content_hash:null,title:'Orna acceptance fixture',category_id:null,reading_status:'reading',created_at:1},updated_at:2,progress_key:'b'.repeat(43)},
  {key:'c'.repeat(43),payload:{kind:'category',id:'category',name:'Orna upgrade 123-1'},updated_at:1}
 ],
 progress:[{key:'b'.repeat(43),page:3,updated_at:2,operation_at:null}],reading_activity:[]
};
const status={scope:'all_reading_data',user_id:'disposable-fixture-owner',reset_version:1,clearing:false,settings_updated_at:42,remaining:{catalog:2,progress:1,uploads:0,activity:0}};

test('only explicitly identified synthetic fixture records with matching inventory can be cleared',()=>{
 assert.deepEqual(assertDisposableLibrary(fixture,status),{records:1,categories:1,progress:1,activityDays:0});
 for(const change of [
  x=>x.catalog[0].payload.title='Personal document',
  x=>x.catalog[0].payload.url='https://example.com/private.pdf',
  x=>x.catalog[0].payload.url+='&private=1',
  x=>x.catalog[1].payload.name='Personal',
  x=>x.progress[0].key='d'.repeat(43),
  x=>x.catalog[0].progress_key='d'.repeat(43),
  x=>x.catalog.pop(),
  x=>x.reading_activity.push({date:'2026-12-19',read_seconds:30})
 ]){
  const x=structuredClone(fixture);change(x);assert.throws(()=>assertDisposableLibrary(x,status),/inventory|fixture/i);
 }
 for(const bad of [{...status,clearing:true},{...status,remaining:{...status.remaining,uploads:1}},{...status,remaining:{...status.remaining,activity:1}},{...status,remaining:{...status.remaining,catalog:3}}]){
  assert.throws(()=>assertDisposableLibrary(fixture,bad),/inventory|fixture/i);
 }
 assert.throws(()=>assertDisposableLibrary({...fixture,catalog:[],progress:[]},{...status,remaining:{catalog:0,progress:0,uploads:0,activity:0}}),/inventory|fixture/i);
});
test('allowlist recognises exact CI web and local PDF sources, never arbitrary local paths',()=>{
 const data=structuredClone(fixture);
 const record=data.catalog[0].payload;
 Object.assign(record,{source:'web',url:'https://mozilla.github.io/pdf.js/?orna-ci=123-1',title:'Orna acceptance web'});
 delete data.catalog[0].progress_key;data.progress=[];
 const before={...status,remaining:{catalog:2,progress:0,uploads:0,activity:0}};
 assert.ok(assertDisposableLibrary(data,before));
 Object.assign(record,{source:'local_pdf',url:'file:///tmp/orna-local-acceptance-123-1/Orna%20%E6%9C%AC%E5%9C%B0%20PDF%20(acceptance).pdf',title:'Orna acceptance local PDF',local_id:'12345678-1234-4234-8234-123456789abc'});
 assert.ok(assertDisposableLibrary(data,before));
 record.url='file:///Users/reader/Orna%20%E6%9C%AC%E5%9C%B0%20PDF%20(acceptance).pdf';
 assert.throws(()=>assertDisposableLibrary(data,before),/fixture/i);
});
test('status must remain unchanged before clear; completed operation has new version and zero rows',()=>{
 assert.doesNotThrow(()=>assertUnchangedStatus(status,structuredClone(status)));
 assert.throws(()=>assertUnchangedStatus(status,{...status,user_id:'other'}),/changed/);
 assert.throws(()=>assertUnchangedStatus(status,{...status,settings_updated_at:43}),/changed/);
 assert.throws(()=>assertUnchangedStatus(status,{...status,remaining:{...status.remaining,progress:2}}),/changed/);
 const done={...status,reset_version:2,remaining:{catalog:0,progress:0,uploads:0,activity:0}};
 assert.doesNotThrow(()=>assertClearedStatus(status,done));
 assert.throws(()=>assertClearedStatus(status,{...done,settings_updated_at:43}),/complete/);
 assert.throws(()=>assertDisposableLibrary(fixture,{...status,scope:'cloud_only'}),/inventory|fixture/i);
 assert.throws(()=>assertDisposableLibrary(fixture,{...status,scope:undefined}),/inventory|fixture/i);
 assert.throws(()=>assertClearedStatus(status,{...status,reset_version:2,clearing:true,remaining:{catalog:0,progress:0,uploads:0,activity:0}}),/complete/);
});
test('production clear is main-only manual dispatch with explicit destructive acknowledgement and protected environment',async()=>{
 const workflow=await readFile(new URL('../.github/workflows/production-cloud-clear.yml',import.meta.url),'utf8');
 assert.match(workflow,/workflow_dispatch:/);
 assert.doesNotMatch(workflow,/^\s+(?:pull_request|push|schedule):/m);
 assert.match(workflow,/github\.ref == 'refs\/heads\/main'/);
 assert.match(workflow,/github\.repository == 'SwordInfra\/Orna'/);
 assert.match(workflow,/inputs\.confirm == true/);
 assert.match(workflow,/environment: orna-production-acceptance/);
 assert.match(workflow,/group: orna-production-acceptance/);
 assert.doesNotMatch(workflow,/upload-artifact/);
 assert.equal(clearApproval('true'),true);assert.equal(clearApproval('false'),false);assert.equal(clearApproval(undefined),false);
});

test('accepts only the two verified historical CI progress identities for the signed-in owner',async()=>{
 const {createHash}=await import('node:crypto');
 const owner='disposable-fixture-owner';
 const key=(id,run)=>createHash('sha256').update(JSON.stringify(['orna-progress-v1',id,'https://mozilla.github.io/pdf.js/web/compressed.tracemonkey-pldi-09.pdf?orna-ci='+run])).digest('base64url');
 const data=structuredClone(fixture);
 for(const run of ['47053567144-1','46799839769-1'])data.progress.push({...fixture.progress[0],key:key(owner,run)});
 const before={...status,remaining:{...status.remaining,progress:3}};
 assert.deepEqual(assertDisposableLibrary(data,before,owner),{records:1,categories:1,progress:3,activityDays:0});
 assert.throws(()=>assertDisposableLibrary(data,before),/inventory|fixture/i);
 assert.throws(()=>assertDisposableLibrary(data,before,'different-owner'),/inventory|fixture/i);
 for(const run of ['47053567144-2','46799839769-2','99999999999-1']){
  const copy=structuredClone(data);copy.progress[1].key=key(owner,run);
  assert.throws(()=>assertDisposableLibrary(copy,before,owner),/inventory|fixture/i);
 }
 const copy=structuredClone(data);copy.catalog[0].payload.title='Private document';
 assert.throws(()=>assertDisposableLibrary(copy,before,owner),/inventory|fixture/i);
 assert.throws(()=>assertDisposableLibrary(data,{...before,remaining:{...before.remaining,uploads:1}},owner),/inventory|fixture/i);
});
