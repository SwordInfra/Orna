import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizePalette, READER_PALETTES, pageFromAnchor, boundedViewport, visiblePage, resolveOutline} from '../src/reader/model.mjs';

test('reading palettes have coherent workspace, paper and text and default to original',()=>{
  assert.deepEqual(Object.keys(READER_PALETTES),['original','warm','green','night']);
  assert.equal(normalizePalette('invalid'),'original');
  for(const [key,p] of Object.entries(READER_PALETTES)){
    assert.equal(normalizePalette(key),key);
    for(const value of Object.values(p))assert.match(value,/^#[0-9a-f]{6}$/i);
  }
});
test('page anchor is explicit, valid and within document bounds',()=>{
  assert.equal(pageFromAnchor('https://example.test/a.pdf#page=7',12),7);
  assert.equal(pageFromAnchor('file:///tmp/a.pdf#zoom=100&page=7',12),7);
  for(const hash of ['','page=-1','page=0','page=1.5','page=13','page=1e1','page=2&page=3'])assert.equal(pageFromAnchor('https://example.test/a.pdf#'+hash,12),null);
});
test('pixel allocation is bounded without changing logical reading size',()=>{
  const page={getViewport:({scale})=>({width:1000*scale,height:2000*scale,scale})};
  const {viewport,pixelWidth,pixelHeight,outputScale}=boundedViewport(page,4,3,16000000);
  assert.equal(viewport.width,4000);
  assert.equal(viewport.height,8000);
  assert.ok(pixelWidth*pixelHeight<=16000000);
  assert.ok(outputScale<1);
  assert.throws(()=>boundedViewport(page,0,1),/scale/i);
});
test('current page is the largest visible area; ties favor earlier page',()=>{
  assert.equal(visiblePage([{page:1,top:-200,bottom:200},{page:2,top:220,bottom:620}],0,600),2);
  assert.equal(visiblePage([{page:2,top:0,bottom:100},{page:1,top:100,bottom:200}],0,200),1);
  assert.equal(visiblePage([{page:1,top:800,bottom:900}],0,600),null);
});
test('outline resolves named and explicit destinations, keeps hierarchy and ignores external actions',async()=>{
  const pdf={numPages:4,getOutline:async()=>[
    {title:'Chapter',dest:'named',items:[{title:'Section',dest:[1,{name:'XYZ'}],items:[]}]},
    {title:'Unresolved',dest:'missing',items:[{title:'Child',dest:[3],items:[]}]},
    {title:'External',url:'https://evil.test',dest:null,items:[]}
  ],getDestination:async name=>name==='named'?[{num:10,gen:0}]:null,getPageIndex:async()=>2};
  assert.deepEqual(await resolveOutline(pdf),[
    {title:'Chapter',page:3,children:[{title:'Section',page:2,children:[]}]},
    {title:'Unresolved',page:null,children:[{title:'Child',page:4,children:[]}]}
  ]);
});

test('high-DPI reading retains physical pixel resolution within the page allocation budget',async()=>{
  const {readerRasterOptions,READER_MAX_CANVAS_PIXELS,READER_MAX_ACTIVE_PAGES}=await import('../src/reader/model.mjs');
  const page={getViewport:({scale})=>({width:612*scale,height:792*scale,scale})};
  const scale=1100/612;
  const raster=readerRasterOptions(2.5);
  const result=boundedViewport(page,scale,raster.dpr,raster.maxPixels);
  assert.equal(result.outputScale,2.5);
  assert.equal(result.pixelWidth,2750);
  assert.ok(Math.abs(result.pixelHeight-(792*scale*2.5))<=2.5);
  assert.ok(READER_MAX_CANVAS_PIXELS*READER_MAX_ACTIVE_PAGES<=48000000);
  const large=boundedViewport(page,8,3,raster.maxPixels);
  assert.ok(large.pixelWidth*large.pixelHeight<=READER_MAX_CANVAS_PIXELS);
  assert.equal(readerRasterOptions(0).dpr,1);
});

test('fractional display dimensions snap to physical pixels without a second bitmap resize',async()=>{
 const {readerPageGeometry,readerPixelOffset,readerPixelGrid}=await import('../src/reader/model.mjs');
 const page={getViewport:({scale})=>({width:595*scale,height:842*scale,scale})};
 for(const dpr of [1,1.25,1.5,2,2.5,3]){
  const scale=1.371;
  const r=boundedViewport(page,scale,dpr);
  const css=readerPageGeometry(r.viewport.width,r.viewport.height,dpr);
  assert.equal(r.cssWidth,css.width);assert.equal(r.cssHeight,css.height);
  assert.ok(Math.abs(r.pixelWidth-css.width*dpr)<1e-8);
  assert.ok(Math.abs(r.pixelHeight-css.height*dpr)<1e-8);
  assert.ok(Math.abs(css.width-r.viewport.width)<=readerPixelGrid(dpr)/2+1e-8);
  for(const origin of [35.25,100.5,-7.37,0]){
   const aligned=(origin+readerPixelOffset(origin,dpr))*dpr;
   assert.ok(Math.abs(aligned-Math.round(aligned))<1e-8);
  }
 }
 const capped=boundedViewport(page,8,3,4000000);
 assert.ok(capped.pixelWidth*capped.pixelHeight<=4000000);
 assert.equal(capped.cssWidth,readerPageGeometry(595*8,842*8,3).width);
});

test('common fractional DPRs align both CSS and physical pixel grids',async()=>{
 const {readerPageGeometry,readerPixelOffset}=await import('../src/reader/model.mjs');
 for(const [dpr,grid] of [[1,1],[1.25,4],[1.5,2],[2,1],[2.5,2],[3,1]]){
  const size=readerPageGeometry(922.25,1193.61,dpr);
  for(const value of [size.width,size.height]){
   assert.equal(Math.abs(value%grid),0);
   assert.ok(Math.abs(value*dpr-Math.round(value*dpr))<1e-8);
  }
  for(const origin of [81.59375,-.796875,100.5]){
   const value=origin+readerPixelOffset(origin,dpr);
   assert.equal(Math.abs(value%grid),0);
  }
 }
});
