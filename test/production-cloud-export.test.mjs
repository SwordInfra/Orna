import test from 'node:test';
import assert from 'node:assert/strict';
import {validateExport} from './production-cloud-export.mjs';
const fixture={format:'orna-cloud-metadata',schema_version:1,exported_at:'2026-12-12T00:00:00.000Z',catalog:[{key:'a'.repeat(43),payload:{kind:'category',id:'category',name:'Reading'},updated_at:1},{key:'b'.repeat(43),payload:{kind:'record',source:'online_pdf',url:'https://example.test/book.pdf',local_id:null,content_hash:null,title:'Book',category_id:'category',reading_status:'reading',created_at:1},updated_at:2,progress_key:'c'.repeat(43)}],progress:[{key:'c'.repeat(43),page:5,updated_at:2,operation_at:null}],reading_activity:[]};
test('production export accepts metadata-only JSON, including an empty library',()=>{
 assert.deepEqual(validateExport(fixture),{records:1,categories:1,progress:1,activityDays:0});
 assert.deepEqual(validateExport({...fixture,catalog:[],progress:[]}),{records:0,categories:0,progress:0,activityDays:0});
});
test('rejects duplicate rows, unsupported format, PDF bytes, credentials, invalid page and leaking fields without echoing data',()=>{
 for(const change of [x=>x.schema_version=2,x=>x.files=['secret'],x=>x.catalog.push(x.catalog[0]),x=>x.catalog[1].payload.cover_key='secret',x=>x.catalog[1].payload.pdf_bytes='secret',x=>x.progress[0].device_id='secret',x=>x.progress[0].page=0,x=>x.progress[0].token='secret',x=>x.reading_activity.push({date:'2026-12-19',read_seconds:20,device_id:'private'}),x=>x.reading_activity.push({date:'2026-02-30',read_seconds:20})]){
  const copy=structuredClone(fixture);change(copy);assert.throws(()=>validateExport(copy),{message:'Invalid cloud export metadata schema'});
 }
});

test('export validates daily activity without any device or document data',()=>{assert.equal(validateExport({...fixture,reading_activity:[{date:'2026-12-19',read_seconds:20}]}).activityDays,1);});
