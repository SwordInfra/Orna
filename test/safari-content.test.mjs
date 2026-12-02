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
