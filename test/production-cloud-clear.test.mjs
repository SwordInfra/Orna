import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {assertDisposableLibrary,assertUnchangedStatus,assertClearedStatus,clearApproval,verifyProductionClear,clearFailureEvidence} from './production-cloud-clear.mjs';

const fixture={
 format:'orna-cloud-metadata',schema_version:1,exported_at:'2026-12-13T00:00:00Z',
 catalog:[
  {key:'a'.repeat(43),payload:{kind:'record',source:'online_pdf',url:'https://mozilla.github.io/pdf.js/web/compressed.tracemonkey-pldi-09.pdf?orna-ci=123-1',local_id:null,content_hash:null,title:'Orna acceptance fixture',category_id:null,reading_status:'reading',created_at:1},updated_at:2,progress_key:'b'.repeat(43)},
  {key:'c'.repeat(43),payload:{kind:'category',id:'category',name:'Orna upgrade 123-1'},updated_at:1}
 ],
 progress:[{key:'b'.repeat(43),page:3,updated_at:2,operation_at:null}]
};
const status={reset_version:1,clearing:false,settings_updated_at:42,remaining:{catalog:2,progress:1,uploads:0}};

test('only explicitly identified synthetic fixture records with matching inventory can be cleared',()=>{
 assert.deepEqual(assertDisposableLibrary(fixture,status),{records:1,categories:1,progress:1});
 for(const change of [
  x=>x.catalog[0].payload.title='Personal document',
  x=>x.catalog[0].payload.url='https://example.com/private.pdf',
  x=>x.catalog[0].payload.url+='&private=1',
  x=>x.catalog[1].payload.name='Personal',
  x=>x.progress[0].key='d'.repeat(43),
  x=>x.catalog[0].progress_key='d'.repeat(43),
  x=>x.catalog.pop()
 ]){
  const x=structuredClone(fixture);change(x);assert.throws(()=>assertDisposableLibrary(x,status),/inventory|fixture/i);
 }
 for(const bad of [{...status,clearing:true},{...status,remaining:{...status.remaining,uploads:1}},{...status,remaining:{...status.remaining,catalog:3}}]){
  assert.throws(()=>assertDisposableLibrary(fixture,bad),/inventory|fixture/i);
 }
 assert.throws(()=>assertDisposableLibrary({...fixture,catalog:[],progress:[]},{...status,remaining:{catalog:0,progress:0,uploads:0}}),/inventory|fixture/i);
});
test('allowlist recognises exact CI web and local PDF sources, never arbitrary local paths',()=>{
 const data=structuredClone(fixture);
 const record=data.catalog[0].payload;
 Object.assign(record,{source:'web',url:'https://mozilla.github.io/pdf.js/?orna-ci=123-1',title:'Orna acceptance web'});
 delete data.catalog[0].progress_key;data.progress=[];
 const before={...status,remaining:{catalog:2,progress:0,uploads:0}};
 assert.ok(assertDisposableLibrary(data,before));
 Object.assign(record,{source:'local_pdf',url:'file:///tmp/orna-local-acceptance-123-1/Orna%20%E6%9C%AC%E5%9C%B0%20PDF%20(acceptance).pdf',title:'Orna acceptance local PDF',local_id:'12345678-1234-4234-8234-123456789abc'});
 assert.ok(assertDisposableLibrary(data,before));
 record.url='file:///Users/reader/Orna%20%E6%9C%AC%E5%9C%B0%20PDF%20(acceptance).pdf';
 assert.throws(()=>assertDisposableLibrary(data,before),/fixture/i);
});
test('status must remain unchanged before clear; completed operation has new version and zero rows',()=>{
 assert.doesNotThrow(()=>assertUnchangedStatus(status,structuredClone(status)));
 assert.throws(()=>assertUnchangedStatus(status,{...status,settings_updated_at:43}),/changed/);
 assert.throws(()=>assertUnchangedStatus(status,{...status,remaining:{...status.remaining,progress:2}}),/changed/);
 assert.doesNotThrow(()=>assertClearedStatus(status,{...status,reset_version:2,settings_updated_at:43,remaining:{catalog:0,progress:0,uploads:0}}));
 assert.throws(()=>assertClearedStatus(status,{...status,reset_version:2,clearing:true,remaining:{catalog:0,progress:0,uploads:0}}),/complete/);
});
test('production clear is main-only manual dispatch with explicit destructive acknowledgement and protected environment',async()=>{
 const workflow=await readFile(new URL('../.github/workflows/production-cloud-clear.yml',import.meta.url),'utf8');
 assert.match(workflow,/workflow_dispatch:/);
 assert.doesNotMatch(workflow,/^\s+(?:pull_request|push|schedule):/m);
 assert.match(workflow,/github\.ref == 'refs\/heads\/main'/);
 assert.match(workflow,/github\.repository == 'SwordInfra\/Orna'/);
 assert.match(workflow,/ORNA_CLEAR_APPROVED: \$\{\{ inputs\.confirm \}\}/);
 assert.match(workflow,/default: false/);
 assert.match(workflow,/environment: orna-production-acceptance/);
 assert.match(workflow,/group: orna-production-acceptance/);
 assert.doesNotMatch(workflow,/upload-artifact/);
 assert.equal(clearApproval('true'),true);assert.equal(clearApproval('false'),false);assert.equal(clearApproval(undefined),false);
});


test('failure evidence contains only fixed diagnostic codes and request-forwarding state',()=>{
 const secret='private-record-title-and-password';
 const x=structuredClone(fixture);x.catalog[0].payload.title=secret;
 let failure;
 try{assertDisposableLibrary(x,status);}catch(e){failure=e;}
 const evidence=clearFailureEvidence(failure,'fixture_inventory',false);
 assert.deepEqual(evidence,{stage:'fixture_inventory',reason:'unrecognised_record',clearRequestForwarded:false});
 assert.doesNotMatch(JSON.stringify(evidence),/private-record|password/);
 assert.deepEqual(clearFailureEvidence(Error(secret),'metadata_download',true),{stage:'metadata_download',reason:'unexpected_error',clearRequestForwarded:true});
 for(const [patch,reason] of [[{clearing:true},'clear_in_progress'],[{remaining:{catalog:3,progress:1,uploads:0}},'catalog_count_mismatch'],[{remaining:{catalog:2,progress:1,uploads:1}},'pending_uploads']]){
  assert.throws(()=>assertDisposableLibrary(fixture,{...status,...patch}),error=>clearFailureEvidence(error,'fixture_inventory',false).reason===reason);
 }
});

test('non-destructive preflight verifies inventory but never authorizes the clear UI or POST',async()=>{
 const calls=[],cookieUser={id:'fixture-account',email:'fixture@example.test',emailVerified:true};
 const response=data=>({ok:()=>true,status:()=>200,json:async()=>data});
 const context={
  request:{
   get:async(url)=>{
    calls.push('GET '+new URL(url).pathname);
    if(url.endsWith('/get-session'))return response({user:cookieUser});
    if(url.endsWith('/devices'))return response({online:0,devices:[]});
    if(url.endsWith('/clear'))return response(status);
    if(url.endsWith('/entitlements'))return response({effective_plan:'pro',subscription:null});
    assert.fail('Unexpected GET');
   },
   post:async(url)=>{calls.push('POST '+new URL(url).pathname);assert.match(url,/sign-(?:in\/email|out)$/);return response({});}
  },
  newPage:async()=>({
   route:async(pattern,handler)=>{
    // Even a spurious clear request before preflight completion is blocked.
    await handler({request:()=>({url:()=> 'https://swordlab.dev/api/products/orna/data/v1/clear',method:()=> 'POST'}),abort:async()=>calls.push('blocked'),continue:async()=>assert.fail('Unexpected clear allowed')});
   },
   goto:async()=>{},
   locator:selector=>({waitFor:async()=>{},click:async()=>assert.fail('Preflight must not open the clear action: '+selector)})
  }),
  close:async()=>{}
 };
 const result=await verifyProductionClear({email:cookieUser.email,password:'fixture-password',approved:false,launch:async()=>({newContext:async()=>context,close:async()=>{}}),readMetadata:async()=>fixture});
 assert.deepEqual(result,{preflight:true,inventory:{records:1,categories:1,progress:1},clearRequestForwarded:false});
 assert.ok(calls.includes('blocked'));
 assert.equal(calls.filter(c=>c.startsWith('POST ')).length,2);
});
