import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyViewportSamples} from './chrome-viewport-probe.mjs';

test('native bridge requires independent explicit page numbers for changed pages',()=>{
  const rows=[{expected:2,messages:[{type:'viewport',page:2}]},{expected:5,messages:[{type:'viewport',page:5}]}];
  assert.equal(classifyViewportSamples(rows),'explicit-page-matched');
  assert.equal(classifyViewportSamples([rows[0],{expected:5,messages:[{type:'viewport',page:2}]}]),'no-verified-page');
  assert.equal(classifyViewportSamples([rows[0]]),'no-verified-page');
  assert.equal(classifyViewportSamples([rows[0],{expected:5,messages:[{type:'viewport',page:5},{type:'viewport',page:6}]}]),'no-verified-page');
});
test('geometry or URL fragments are not page evidence',()=>{
  assert.equal(classifyViewportSamples([{expected:2,messages:[{type:'viewport',pageY:10,pageWidth:200}]},{expected:5,messages:[{type:'viewport',pageY:40,pageWidth:200}]}]),'geometry-only');
  assert.equal(classifyViewportSamples([{expected:2,messages:[{type:'documentLoaded'}]},{expected:5,messages:[]}]),'no-verified-page');
});

test('uniform fixture geometry counts continuous boundaries, not absolute pages',async()=>{
  const {estimateUniformScroll}=await import('./chrome-viewport-probe.mjs');
  const v=pageY=>({type:'viewport',pageY,pageWidth:816,viewportWidth:899,viewportHeight:707});
  const state={page:2,previous:null};
  const forward=estimateUniformScroll(state,[v(0),v(-350),v(-710),v(354),v(0),v(-350),v(-710),v(354),v(0),v(-350),v(-710),v(354)],0);
  assert.equal(forward.page,5);
  const backward=estimateUniformScroll({page:5,previous:v(-700)},[v(-350),v(0),v(350),v(-707),v(-350),v(0),v(350),v(-707)],0);
  assert.equal(backward.page,3);
  // Identical screen-relative rectangles can belong to different actual pages.
  // A direct jump from page 2 to page 8 with unchanged geometry is invisible.
  assert.equal(estimateUniformScroll({page:2,previous:v(0)},[v(0)],0).page,2);
});
test('geometry research invalidates on dropped events, layout changes, or absent data',async()=>{
  const {estimateUniformScroll}=await import('./chrome-viewport-probe.mjs');
  const v={type:'viewport',pageY:1,pageWidth:816,viewportWidth:899,viewportHeight:707};
  assert.equal(estimateUniformScroll({page:2,previous:v},[v],1).page,null);
  assert.equal(estimateUniformScroll({page:2,previous:v},[{...v,pageWidth:900}],0).page,null);
  assert.equal(estimateUniformScroll({page:2,previous:v},[],0).page,null);
  assert.equal(estimateUniformScroll({page:null,previous:v},[v],0).page,null);
});

test('identical screen rectangles at distinct pages prove absolute-position ambiguity',async()=>{
  const {hasGeometryCollision}=await import('./chrome-viewport-probe.mjs');
  const rect={type:'viewport',pageX:34.5,pageY:1,pageWidth:816,viewportWidth:899,viewportHeight:707};
  assert.equal(hasGeometryCollision([{expected:2,messages:[rect]},{expected:7,messages:[rect]}]),true);
  assert.equal(hasGeometryCollision([{expected:2,messages:[rect]},{expected:7,messages:[{...rect,pageY:100}]}]),false);
  assert.equal(hasGeometryCollision([{expected:2,messages:[rect]},{expected:7,messages:[]}]),false);
});

test('outer scroll candidates distinguish missing, invariant and varying offsets',async()=>{
  const {classifyOuterScroll}=await import('./chrome-viewport-probe.mjs');
  const sample=(expected,offsets,events={})=>({expected,outer:{offsets,events}});
  assert.equal(classifyOuterScroll([]).result,'insufficient-samples');
  assert.equal(classifyOuterScroll([sample(2,{}),sample(7,{})]).result,'no-offsets');
  const stationary=classifyOuterScroll([sample(2,{windowY:0,embedY:0}),sample(7,{windowY:0,embedY:0},{windowScroll:2}),sample(9,{windowY:0,embedY:0})]);
  assert.equal(stationary.result,'invariant-offsets');
  assert.deepEqual(stationary.changedFields,[]);
  assert.equal(stationary.eventCounts.windowScroll,2);
  const changing=classifyOuterScroll([sample(2,{windowY:100,embedY:0}),sample(7,{windowY:700,embedY:0}),sample(9,{windowY:900,embedY:0})]);
  assert.equal(changing.result,'varying-offsets-unverified');
  assert.deepEqual(changing.changedFields,['windowY']);
});
