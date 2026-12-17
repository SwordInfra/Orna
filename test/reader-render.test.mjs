import test from 'node:test';
import assert from 'node:assert/strict';
import {renderReaderPage} from '../src/reader/render.mjs';
function fixture(){
  let cancelled=0,cleanups=0,renderOptions;
  const page={getViewport:({scale})=>({width:600*scale,height:800*scale}),
    render:options=>{renderOptions=options;return {promise:Promise.resolve(),cancel:()=>{cancelled++;}};},
    cleanup:()=>{cleanups++;}};
  const canvas={style:{},width:0,height:0,getContext:()=>({})};
  return {page,canvas,get cancelled(){return cancelled},get cleanups(){return cleanups},get renderOptions(){return renderOptions}};
}
test('renders bounded canvas at logical size without changing original document colors',async()=>{
  const f=fixture();
  const result=await renderReaderPage(f.page,f.canvas,{scale:2,dpr:2,maxPixels:1000000});
  assert.equal(f.canvas.style.width,'1200px');
  assert.equal(f.canvas.style.height,'1600px');
  assert.ok(f.canvas.width*f.canvas.height<=1000000);
  assert.equal(f.renderOptions.canvas,f.canvas);
  assert.equal(result.viewport.width,1200);
  assert.equal(f.renderOptions.pageColors,undefined);
});
test('aborting a pending render cancels PDF.js and releases the canvas',async()=>{
  const f=fixture(),controller=new AbortController();
  let reject;
  f.page.render=()=>({promise:new Promise((_,r)=>{reject=r}),cancel:()=>reject(Error('cancelled'))});
  const rendering=renderReaderPage(f.page,f.canvas,{scale:1,signal:controller.signal});
  controller.abort(new Error('revoked'));
  await assert.rejects(rendering,/revoked/);
  assert.equal(f.canvas.width,0);
  assert.equal(f.canvas.height,0);
});
test('passes selected colors to PDF.js without altering the document model',async()=>{
  const f=fixture(),pageColors={background:'#e5efdf',foreground:'#354936'};
  await renderReaderPage(f.page,f.canvas,{pageColors});
  assert.deepEqual(f.renderOptions.pageColors,pageColors);
});

test('canvas uses matching physical backing and CSS geometry at nonintegral zoom',async()=>{
 const f=fixture(),scale=1.337,dpr=1.25;
 const r=await renderReaderPage(f.page,f.canvas,{scale,dpr});
 assert.ok(Math.abs(parseFloat(f.canvas.style.width)*dpr-f.canvas.width)<1e-8);
 assert.ok(Math.abs(parseFloat(f.canvas.style.height)*dpr-f.canvas.height)<1e-8);
 assert.equal(f.renderOptions.transform[0],r.pixelWidth/r.viewport.width);
 assert.equal(f.renderOptions.transform[3],r.pixelHeight/r.viewport.height);
});
