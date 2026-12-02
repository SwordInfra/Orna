import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {JSDOM} from 'jsdom';

test('Safari content experiment requires same-document ticket and tracked record, restores styles on removal',async()=>{
  const {outputFiles}=await build({entryPoints:['src/browser/safari-content.mjs'],bundle:true,format:'iife',write:false});
  const url='https://example.test/book.pdf';
  const dom=new JSDOM('<html style="overflow:hidden"><body><embed type="application/pdf" style="height:100%;width:100%"></body></html>',{url,runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window,d=w.document;
  Object.defineProperty(d,'contentType',{value:'application/pdf'});
  let tracked=true,changed,shadow;
  const originalAttach=w.Element.prototype.attachShadow;
  w.Element.prototype.attachShadow=function(init){shadow=originalAttach.call(this,init);return shadow;};
  const messages=[];
  w.browser={runtime:{sendMessage:async message=>{messages.push(message);throw Error('Unexpected write');}},storage:{local:{get:async()=>({'book:a':tracked?{tracked:true,kind:'pdf',url}:null})},onChanged:{addListener:fn=>{changed=fn;},removeListener:()=>{changed=null;}}}};
  w.fetch=async()=>new Response('%PDF-1.5 mock');
  w.TextDecoder=TextDecoder;
  w.scrollTo=()=>{};
  const embed=d.querySelector('embed');
  embed.getBoundingClientRect=()=>({width:1310,height:parseFloat(embed.style.height),top:0});
  w.eval(outputFiles[0].text);
  const controller=w.__ornaSafariGeometry;
  try{
    const pages=[{w:612,h:792},{w:612,h:792}];
    await assert.rejects(controller.start(url,'stale','a',pages),/document changed/);
    assert.equal(await controller.begin(url,'ticket'),13);
    assert.equal(w.atob(controller.chunk(url,'ticket',0)),'%PDF-1.5 mock');
    controller.release('ticket');
    await assert.rejects(controller.start(url,'stale','a',pages),/document changed/);
    assert.equal(embed.style.height,'100%');
    const result=await controller.start(url,'ticket','a',pages);
    assert.equal(result.confidence,'estimated');
    assert.equal(embed.style.height,result.height+'px');
    assert.equal(d.documentElement.style.overflow,'auto');
    assert.equal(typeof changed,'function');
    // Programmatic clicks and scrolling must not write estimated progress.
    shadow.getElementById('confirmed').value='2';
    shadow.getElementById('save').click();
    w.dispatchEvent(new w.Event('scroll'));
    await new Promise(resolve=>setTimeout(resolve,25));
    assert.deepEqual(messages,[]);
    changed({'book:a':{newValue:{tracked:true,kind:'pdf',url,progress:{version:2,page:2,updatedAt:100}}}},'local');
    assert.equal(shadow.getElementById('save').disabled,true);
    tracked=false;changed({'book:a':{newValue:null}},'local');
    assert.equal(embed.style.height,'100%');
    assert.equal(d.documentElement.style.overflow,'hidden');
    assert.equal(d.body.style.overflow,'');
    assert.equal(changed,null);
    await assert.rejects(controller.start(url,'ticket','a',pages),/no longer available/);
  }finally{controller.stop();w.close();}
});

test('verified experimental auto-save debounces outer scroll and stops on layout change',async()=>{
  const {outputFiles}=await build({entryPoints:['src/browser/safari-content.mjs'],bundle:true,format:'iife',write:false});
  const url='https://example.test/book.pdf';
  const dom=new JSDOM('<html><body><embed type="application/pdf" style="height:100%;width:100%"></body></html>',{url,runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window,d=w.document;
  Object.defineProperty(d,'contentType',{value:'application/pdf'});
  let book={tracked:true,kind:'pdf',url,progress:{version:2,page:8,updatedAt:100}},shadow,scroll,y=0;
  const originalAttach=w.Element.prototype.attachShadow;
  w.Element.prototype.attachShadow=function(init){shadow=originalAttach.call(this,init);return shadow;};
  const add=w.addEventListener.bind(w);
  w.addEventListener=(kind,fn,options)=>{if(kind==='scroll')scroll=fn;return add(kind,fn,options);};
  Object.defineProperty(w,'scrollY',{get:()=>y});
  Object.defineProperty(w,'innerHeight',{value:799});
  Object.defineProperty(w,'innerWidth',{value:1324});
  const messages=[];
  w.browser={runtime:{sendMessage:async m=>{
    messages.push(m);
    if(m.type==='enable-auto')return {ok:true,enabled:true};
    if(m.type==='disable-auto')return {ok:true,enabled:false};
    assert.equal(m.type,'auto-page');
    assert.equal(m.expectedRevision,book.progress.updatedAt);
    assert.equal(m.expectedPage,book.progress.page);
    book={...book,progress:{version:2,page:m.page,updatedAt:book.progress.updatedAt+1}};
    return {ok:true,progress:book.progress};
  }},storage:{local:{get:async()=>({'book:a':book})},onChanged:{addListener(){},removeListener(){}}}};
  w.fetch=async()=>new Response('%PDF-1.5 mock');
  w.TextDecoder=TextDecoder;
  w.scrollTo=(_,target)=>{y=target;};
  const embed=d.querySelector('embed');
  embed.getBoundingClientRect=()=>({width:1310,height:parseFloat(embed.style.height),top:-y});
  w.eval(outputFiles[0].text);
  const controller=w.__ornaSafariGeometry;
  const pause=ms=>new Promise(r=>setTimeout(r,ms));
  try{
    await controller.begin(url,'ticket-1234567890123456');controller.release('ticket-1234567890123456');
    await controller.start(url,'ticket-1234567890123456','a',Array.from({length:17},()=>({w:612,h:792})));
    await pause(80);
    const $=id=>shadow.getElementById(id);
    const checkpoint=async(page,position)=>{y=position;$('confirmed').value=String(page);await $('checkpoint').onclick({isTrusted:true});};
    await checkpoint(3,2000);
    assert.deepEqual(messages,[]);
    await checkpoint(15,13650);
    assert.equal(messages[0].type,'enable-auto');
    assert.equal(book.progress.page,8,'enabling does not publish initial page');
    y=12680;scroll({isTrusted:true});await pause(100);
    y=11680;scroll({isTrusted:true});await pause(950);
    assert.deepEqual(messages.map(m=>m.type),['enable-auto','auto-page']);
    assert.equal(book.progress.page,13);
    y=10700;scroll({isTrusted:true});w.dispatchEvent(new w.Event('resize'));
    await pause(950);
    assert.deepEqual(messages.map(m=>m.type),['enable-auto','auto-page','disable-auto']);
    assert.equal(book.progress.page,13);
    assert.equal($('checkpoint').disabled,true);
  }finally{controller.stop();w.close();}
});


test('signed native PDF fetch uses the actual URL, scoped original record and no cookies or redirects',async()=>{
  const {outputFiles}=await build({entryPoints:['src/browser/safari-content.mjs'],bundle:true,format:'iife',write:false});
  const path='https://'+'a'.repeat(32)+'.r2.cloudflarestorage.com/orna-storage/user/'+'b'.repeat(43)+'/12345678-1234-1234-1234-123456789abc/book.pdf';
  const url=path+'?X-Amz-Signature='+'c'.repeat(64),book={id:'a',tracked:true,kind:'pdf',url:'https://example.test/book.pdf',cloudReader:{path,scope:'account-a'},progress:{version:2,page:1,updatedAt:10}};
  const dom=new JSDOM('<html><body><embed type="application/pdf" style="height:100%"></body></html>',{url:url+'#page=2',runScripts:'outside-only',pretendToBeVisual:true});
  const w=dom.window,d=w.document;let changed,options;
  Object.defineProperty(d,'contentType',{value:'application/pdf'});
  w.browser={storage:{local:{get:async()=>({'book:a':book})},onChanged:{addListener:fn=>{changed=fn;},removeListener(){}}}};
  w.TextDecoder=TextDecoder;w.scrollTo=()=>{};
  w.fetch=async(u,o)=>{assert.equal(u,url);options=o;return new Response('%PDF-1.5 mock');};
  const embed=d.querySelector('embed');
  embed.getBoundingClientRect=()=>({width:1310,height:parseFloat(embed.style.height),top:0});
  w.eval(outputFiles[0].text);const c=w.__ornaSafariGeometry,pages=[{w:612,h:792},{w:612,h:792}];
  try{
    await c.begin(url,'ticket');c.release('ticket');
    assert.equal(options.credentials,'omit');assert.equal(options.redirect,'error');assert.equal(options.referrerPolicy,'no-referrer');
    await assert.rejects(c.start(url,'ticket','a',pages,'en','wrong'),/no longer available/);
    await c.start(url,'ticket','a',pages,'en','account-a');
    assert.notEqual(embed.style.height,'100%');
    changed({'book:a':{newValue:{...book,cloudReader:undefined}}},'local');
    assert.equal(embed.style.height,'100%');
  }finally{c.stop();w.close();}
});
