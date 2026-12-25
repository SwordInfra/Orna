import test from 'node:test';
import assert from 'node:assert/strict';
import {isMimeSender,mimeRecordUrl} from '../src/reader/route.mjs';
import {pdfStream,streamAnchor} from '../src/reader/mime.mjs';
const url='https://example.test/report?document=1';
const runtime={id:'test',getURL:p=>'chrome-extension://test/'+p};
const browser={runtime,tabs:{get:async id=>({id,url:url+'#page=9'})}};
const sender={id:'test',url:runtime.getURL('src/reader/reader.html'),frameId:5,tab:{id:12,url}};
const info={mimeType:'application/pdf',tabId:12,embedded:false,streamUrl:'blob:extension/one-use',originalUrl:url};
test('only a browser supplied PDF stream can start the public viewer, even with no suffix or file grant',async()=>{
 for(const originalUrl of [url,'file:///tmp/book.pdf','blob:https://example.test/abc']){
   const data=await pdfStream({...browser,mimeHandler:{getStreamInfo:async()=>({...info,originalUrl})}});
   assert.equal(data.streamUrl,info.streamUrl);
   assert.equal(data.source,originalUrl===url?url+'#page=9':originalUrl);
 }
 for(const bad of [{embedded:true},{mimeType:'text/html'},{streamUrl:''},{tabId:-1}]){
   await assert.rejects(pdfStream({...browser,mimeHandler:{getStreamInfo:async()=>({...info,...bad})}}));
 }
 await assert.rejects(pdfStream(browser));
});
test('MIME identity requires the packaged handler and matching live tab, not a source selected by the caller',()=>{
 assert.equal(isMimeSender(sender,browser),true);
 for(const bad of [{id:'other'},{url:sender.url+'?url='+url},{url:sender.url+'#page=1'},{frameId:-1},{tab:null}])
   assert.equal(isMimeSender({...sender,...bad},browser),false);
 assert.equal(mimeRecordUrl(sender.tab,url+'#page=9'),url);
 assert.equal(mimeRecordUrl({...sender.tab,pendingUrl:'https://other.example/'},url),null);
 assert.equal(mimeRecordUrl(sender.tab,url+'2'),null);
 assert.equal(mimeRecordUrl({url:'blob:abc'},'blob:abc'),null);
});
test('only a confirmed opening anchor in this tab and session is consumed on refresh',()=>{
 const stored=new Map(),storage={getItem:k=>stored.get(k),setItem:(k,v)=>stored.set(k,v)};
 const open=(scope='a',source=url+'#page=2')=>streamAnchor(source,scope,{recordId:'book',createdAt:1},storage);
 const anchor=open();
 assert.equal(open().source,url+'#page=2');
 anchor.confirmed();
 assert.equal(open().source,url+'#page=2');
 anchor.painted();
 assert.equal(open().source,url);
 assert.equal(open('b').source,url+'#page=2');
 assert.equal(open('a',url+'#page=3').source,url+'#page=3');
 assert.doesNotMatch(JSON.stringify([...stored]),/example|document/);
});

test('the extension ships no screenshot recognizer or private browser database reader',async()=>{
 const {readdir,readFile}=await import('node:fs/promises');
 const src=new URL('../src/',import.meta.url);
 const scripts=(await readdir(src,{recursive:true})).filter(path=>/\.m?js$/.test(path));
 for(const path of scripts){
   const code=await readFile(new URL(path,src),'utf8');
   assert.equal(/captureVisibleTab|pdfSQLite|supportsVisualProgress|allowNative\b/.test(code),false,path);
 }
});

test('the global Reader needs no native viewer grants or secondary record identifiers',async()=>{
 const {readFile}=await import('node:fs/promises');
 const manifest=JSON.parse(await readFile(new URL('../manifest.json',import.meta.url),'utf8'));
 assert.equal(manifest.minimum_chrome_version,'151');
 assert.equal(manifest.optional_permissions,undefined);
 assert.deepEqual(manifest.optional_host_permissions,['http://*/*','https://*/*']);
 const {identity}=await import('../src/record-store.mjs');
 const {findTrackedRecord}=await import('../src/core.mjs');
 const path='/api/orna/v1/pdf/'+'a'.repeat(43)+'/content';
 const book={id:'b',kind:'pdf',url,tracked:true,cloudReader:{path}};
 assert.deepEqual(identity(book),{id:'b',kind:'pdf',url,tracked:true});
 assert.equal(findTrackedRecord([book],'https://swordlab.dev'+path+'?ticket=test'),undefined);
});
