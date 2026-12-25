import test from 'node:test';
import assert from 'node:assert/strict';
import {bindEnrolledPdf} from '../src/reader/mime.mjs';
const pdf={id:'record',tracked:true,kind:'pdf',url:'https://example.test/download?id=2',progress:{page:4}};
test('saving a PDF binds the existing frame without ever navigating or refetching',async()=>{
 let current={id:4,url:pdf.url+'#page=79',active:true},calls=[];
 const api={tabs:{get:async()=>current,update:assert.fail},runtime:{sendMessage:async m=>{calls.push(m);return {accepted:true};}}};
 const options={api,tab:{...current},book:pdf,assertActive:async()=>{}};
 assert.equal(await bindEnrolledPdf(options),true);
 assert.deepEqual(calls,[{namespace:'orna-reader',tabId:4,type:'mime-enrolled'}]);
 current={...current,url:'https://example.test/elsewhere'};
 assert.equal(await bindEnrolledPdf(options),false);
 current={...options.tab,pendingUrl:'https://example.test/elsewhere'};
 assert.equal(await bindEnrolledPdf(options),false);
 current=options.tab;
 assert.equal(await bindEnrolledPdf({...options,book:{...pdf,kind:'web'}}),false);
 assert.equal(calls.length,1);
 api.runtime.sendMessage=async()=>{throw Error('closed frame');};
 assert.equal(await bindEnrolledPdf(options),false);
});

test('production manifest handles standalone PDFs on installation',async()=>{
 const {readFile}=await import('node:fs/promises');
 const manifest=JSON.parse(await readFile('manifest.json','utf8'));
 assert.deepEqual(manifest.mime_types_handler,{'application/pdf':{handler_url:'src/reader/reader.html',can_embed:false}});
});
