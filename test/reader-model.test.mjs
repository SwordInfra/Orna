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
