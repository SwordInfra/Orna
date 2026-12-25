import test from 'node:test';
import assert from 'node:assert/strict';
import {readerSource,readerFetchOptions,switchEnrolledPdf} from '../src/reader/source.mjs';
const pdf={id:'record',tracked:true,kind:'pdf',url:'https://example.test/download?id=2',progress:{page:4}};
const base='chrome-extension://fixture/src/reader/reader.html';
test('record-only source validation, credentials and explicit permissions',async()=>{
 const api={permissions:{contains:async()=>true},extension:{isAllowedFileSchemeAccess:async()=>true}};
 assert.deepEqual(await readerSource(pdf,api),{url:pdf.url,kind:'online'});
 assert.deepEqual(await readerSource({...pdf,url:'file:///tmp/book.pdf'},api),{url:'file:///tmp/book.pdf',kind:'local'});
 assert.equal(await readerSource({...pdf,url:'https://user:pass@example.test/book.pdf'},api),null);
 assert.equal(await readerSource({...pdf,kind:'web'},api),null);
 assert.equal(await readerSource({...pdf,url:'file://remote/book.pdf'},api),null);
 api.permissions.contains=async()=>false;
 assert.equal(await readerSource(pdf,api),null);
 api.extension.isAllowedFileSchemeAccess=async()=>false;
 assert.equal(await readerSource({...pdf,url:'file:///tmp/book.pdf'},api),null);
 const signal=new AbortController().signal;
 assert.equal(readerFetchOptions('online',signal).credentials,'include');
 for(const kind of ['local','cloud'])assert.equal(readerFetchOptions(kind,signal).credentials,'omit');
 assert.equal(readerFetchOptions('online',signal).redirect,'error');
});
test('current PDF switches the same tab, preserving explicit anchor and rejecting changed tab',async()=>{
 let current={id:4,url:pdf.url+'#page=79',active:true},updates=[];
 const api={tabs:{get:async()=>current,update:async(id,changes)=>updates.push({id,...changes})}};
 const options={api,tab:{...current},book:pdf,route:{base,accessId:'session'},allowed:async()=>true,assertActive:async()=>{}};
 assert.equal(await switchEnrolledPdf(options),true);
 assert.equal(updates[0].id,4);
 assert.match(updates[0].url,/record=record&session=session#page=79$/);
 current={...current,url:'https://example.test/elsewhere'};
 assert.equal(await switchEnrolledPdf(options),false);
 current={...options.tab,pendingUrl:'https://example.test/elsewhere'};
 assert.equal(await switchEnrolledPdf(options),false);
 current=options.tab;
 assert.equal(await switchEnrolledPdf({...options,allowed:async()=>false}),false);
 assert.equal(await switchEnrolledPdf({...options,book:{...pdf,kind:'web'}}),false);
 assert.equal(updates.length,1);
});

test('production manifest handles standalone PDFs on installation',async()=>{
 const {readFile}=await import('node:fs/promises');
 const manifest=JSON.parse(await readFile('manifest.json','utf8'));
 assert.deepEqual(manifest.mime_types_handler,{'application/pdf':{handler_url:'src/reader/reader.html',can_embed:false}});
});
