import test from 'node:test';
import assert from 'node:assert/strict';
import {readReaderBytes,downloadProgress} from '../src/reader/loading.mjs';

test('download reports actual bytes and known length, never a fabricated percentage',async()=>{
 const reports=[];
 const response=new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array([1,2]));c.enqueue(new Uint8Array([3,4]));c.close();}}),{headers:{'content-length':'4'}});
 assert.deepEqual(await readReaderBytes(response,{limit:8,onProgress:p=>reports.push(p)}),new Uint8Array([1,2,3,4]));
 assert.deepEqual(reports,[{loaded:0,total:4},{loaded:2,total:4},{loaded:4,total:4}]);
 assert.equal(downloadProgress(2,4),50);
 assert.equal(downloadProgress(4,4),100);
 assert.equal(downloadProgress(2,null),null);
 assert.equal(downloadProgress(5,4),null);
});
test('unknown or encoded content length remains indeterminate',async()=>{
 for(const headers of [{},{'content-length':'4','content-encoding':'gzip'},{'content-length':'0'}]){
  const reports=[];await readReaderBytes(new Response(new Uint8Array([1,2]),{headers}),{limit:8,onProgress:p=>reports.push(p)});
  assert.equal(reports.at(-1).total,null);
  assert.equal(reports.at(-1).loaded,2);
 }
});
test('bounded reader rejects oversize, incomplete or aborted transport',async()=>{
 await assert.rejects(readReaderBytes(new Response(new Uint8Array(5)),{limit:4}),/无法读取/);
 await assert.rejects(readReaderBytes(new Response(new Uint8Array(3),{headers:{'content-length':'4'}}),{limit:8}),/无法读取/);
 const abort=new AbortController();abort.abort(new Error('cancelled'));
 await assert.rejects(readReaderBytes(new Response(new Uint8Array(2)),{limit:8,signal:abort.signal}),/cancelled/);
});

test('one unknown-length stream exceeding 128 MiB feeds PDF.js from local Blob slices',async()=>{
 const block=1024*1024,part=new Uint8Array(block),abort=new AbortController();
 let index=0;
 const response=new Response(new ReadableStream({pull(c){
  if(index===128){c.enqueue(Uint8Array.of(22));c.close();return;}
  part[0]=index++;c.enqueue(part);
 }},{highWaterMark:0}));
 const source=await readReaderBytes(response,{signal:abort.signal});
 assert.equal(source.length,128*block+1);
 assert.equal(source.chunkSize,block);
 assert.equal(source.initialData.length,block);
 assert.equal(source.initialData[0],0);
 assert.equal((await source.read(87*block,88*block))[0],87);
 assert.deepEqual(await source.read(128*block,source.length),Uint8Array.of(22));
 abort.abort();
 await assert.rejects(source.read(0,block));
});

test('brand loading feedback tracks real bytes and stays until paint; errors stop the loader',async()=>{
 const {JSDOM}=await import('jsdom');
 const {installReaderLoading}=await import('../src/reader/loading.mjs');
 const {readFile}=await import('node:fs/promises');
 const dom=new JSDOM(await readFile('src/reader/reader.html','utf8'));
 const doc=dom.window.document,loading=installReaderLoading(doc,x=>x);
 const status=doc.getElementById('status'),detail=doc.getElementById('loading-detail'),workspace=doc.getElementById('workspace');
 try{
  assert.equal(status.hidden,false);
  assert.ok(doc.getElementById('loading-logo').getAttribute('src').endsWith('icon-128.png'));
  assert.equal(doc.querySelector('progress'),null);
  loading.stage('download',{loaded:50,total:100});
  assert.equal(detail.textContent,'50%');
  loading.stage('download',{loaded:2048,total:null});assert.equal(detail.textContent,'2 KiB');
  loading.stage('parse');assert.equal(detail.textContent,'');assert.equal(status.hidden,false);
  loading.stage('render');assert.equal(status.hidden,false);assert.equal(workspace.getAttribute('aria-busy'),'true');
  loading.complete();assert.equal(status.hidden,true);assert.equal(workspace.getAttribute('aria-busy'),'false');
  loading.error('Failed');loading.complete();loading.stage('download',{loaded:100,total:100});
  assert.equal(status.hidden,false);assert.equal(status.dataset.stage,'error');assert.equal(detail.hidden,true);
 }finally{dom.window.close();}
});
