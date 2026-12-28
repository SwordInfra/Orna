import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {cp,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {JSDOM} from 'jsdom';
import {installReaderProbe} from './reader-probe.mjs';

async function fixture(t,{cached=false}={}){
  const payload=await mkdtemp(join(tmpdir(),'orna-reader-probe-'));
  t.after(()=>rm(payload,{recursive:true,force:true}));
  const dir=join(payload,'src/reader');
  await mkdir(dir,{recursive:true});
  await cp('src/core.mjs',join(dir,'../core.mjs'));
  await cp('src/reader/loading.mjs',join(dir,'loading.mjs'));
  await writeFile(join(dir,'mime.mjs'),'export const pdfStream=api=>api.getStreamInfo();');
  const entry=join(dir,'entry.mjs');
  if(cached){
    await writeFile(join(dir,'pdf-cache.mjs'),'export const readCachedPdf=async({body})=>({bytes:body,hit:true});');
    await writeFile(entry,'export{pdfStream}from"./mime.mjs";export{readCachedPdf}from"./pdf-cache.mjs";');
  }else await writeFile(entry,'export{pdfStream}from"./mime.mjs";export{readReaderBytes}from"./loading.mjs";');
  await installReaderProbe(payload);
  await installReaderProbe(payload);
  assert.equal((await readFile(entry,'utf8')).match(/_test-reader/g)?.length,2);
  const dom=new JSDOM('<input id="page-number" value="1"><div id="status" data-stage="ready"></div><button id="selection-highlight" hidden></button><div class="pdf-page" data-page="7" data-rendered="true"><canvas></canvas></div>',{pretendToBeVisual:true});
  const {document,Event,innerHeight}=dom.window;
  document.querySelector('canvas').getBoundingClientRect=()=>({top:40,bottom:640});
  let listener;
  const chrome={runtime:{id:'fixture',onMessage:{addListener:fn=>{listener=fn;}}}};
  const globals={document,Event,innerHeight,chrome};
  for(const [name,value] of Object.entries(globals)){
    const prior=Object.getOwnPropertyDescriptor(globalThis,name);
    globalThis[name]=value;
    t.after(()=>{if(prior)Object.defineProperty(globalThis,name,prior);else delete globalThis[name];});
  }
  t.after(()=>dom.window.close());
  function read(fields={},id='fixture'){
    let state;
    listener({namespace:'orna-test-reader',...fields},{id},result=>{state=result;});
    return state;
  }
  return {document,read,...await import(pathToFileURL(entry))};
}

test('fixture observes one MIME read and exercises the real page control on the correct tab',async t=>{
  const {document,read,pdfStream,readReaderBytes}=await fixture(t);
  let calls=0,changes=0;
  await pdfStream({getStreamInfo(){calls++;return {tabId:7};}});
  const response=new Response('%PDF-');
  assert.equal((await readReaderBytes(response)).byteLength,5);
  assert.equal(calls,1);
  assert.deepEqual(read(),{page:1,ready:true,rendered:false,tracked:false});
  document.getElementById('page-number').onchange=()=>changes++;
  assert.equal(read({tabId:42,goTo:7}),undefined);
  assert.equal(read({goTo:7},'other'),undefined);
  Object.defineProperty(document,'visibilityState',{value:'hidden'});
  assert.equal(read({goTo:7}),undefined);
  document.getElementById('selection-highlight').hidden=false;
  assert.deepEqual(read({tabId:7,goTo:7}),{page:7,ready:true,rendered:true,tracked:true});
  assert.equal(changes,1);
  const layer=document.createElement('div');
  layer.className='textLayer';
  layer.textContent='Test page 7';
  document.querySelector('.pdf-page').appendChild(layer);
  assert.deepEqual(read({tabId:7,fixturePage:true}),{page:7,ready:true,rendered:true,tracked:true,fixturePage:7,timeOrigin:performance.timeOrigin});
  layer.textContent='Private text';
  const state=read({tabId:7,fixturePage:true});
  assert.equal(state.fixturePage,null);
  assert.doesNotMatch(JSON.stringify(state),/Private text/);
  assert.ok(!('timeOrigin' in read({tabId:7})));
});

test('fixture reports only the hash and length of the actual private Reader response',async t=>{
  const {read,pdfStream,readReaderBytes}=await fixture(t);
  await pdfStream({getStreamInfo:()=>({tabId:42})});
  const response=new Response('%PDF-');
  Object.defineProperty(response,'url',{value:'https://swordlab.dev/api/orna/v1/pdf/'+'a'.repeat(43)+'/content?ticket=private'});
  await readReaderBytes(response);
  assert.equal(read({tabId:7}),undefined);
  assert.ok(!('archive' in read()));
  assert.deepEqual(read({tabId:42,archive:true}).archive,{bytes:5,sha256:createHash('sha256').update('%PDF-').digest('hex')});
});

test('fixture cannot sample a private response without a MIME tab',async t=>{
  const {readReaderBytes}=await fixture(t);
  await assert.rejects(readReaderBytes(new Response('%PDF-')),/Missing MIME tab/);
});

test('the probe also observes authorized cache hits without another read',async t=>{
  const {read,pdfStream,readCachedPdf}=await fixture(t,{cached:true});
  await pdfStream({getStreamInfo:()=>({tabId:42})});
  const body=new TextEncoder().encode('%PDF-fixture');
  assert.deepEqual(await readCachedPdf({cloudKey:'key',body}),{bytes:body,hit:true});
  assert.deepEqual(read({tabId:42,archive:true}).archive,{bytes:body.length,sha256:createHash('sha256').update(body).digest('hex')});
});
