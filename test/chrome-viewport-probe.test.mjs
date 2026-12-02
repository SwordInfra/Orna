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
