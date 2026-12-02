import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyAutomationSamples} from './chrome-automation-probe.mjs';

test('a tab-scoped browser automation probe must match changed pages, not stale or ambiguous controls',()=>{
  const row=(expected,values)=>({expected,available:true,controls:values.map(page=>({page}))});
  assert.equal(classifyAutomationSamples([row(2,[2]),row(5,[5]),row(3,[3])]),'exact-page-matched');
  assert.equal(classifyAutomationSamples([row(2,[2]),row(5,[2])]),'no-verified-page');
  assert.equal(classifyAutomationSamples([row(2,[2]),row(5,[5,5])]),'no-verified-page');
  assert.equal(classifyAutomationSamples([row(2,[2])]),'no-verified-page');
  assert.equal(classifyAutomationSamples([{expected:2,available:false},{expected:5,available:false}]),'api-unavailable');
  assert.equal(classifyAutomationSamples([{expected:2,available:true,error:'denied'},row(5,[5])]),'api-error');
});

test('unavailable API needs one actual observation, while an available API requires all three native pages',async()=>{
  const {hasCompleteAutomationEvidence}=await import('./chrome-automation-probe.mjs');
  assert.equal(hasCompleteAutomationEvidence({result:'api-unavailable',samples:[{expected:2,available:false}]}),true);
  assert.equal(hasCompleteAutomationEvidence({result:'api-unavailable',samples:[]}),false);
  assert.equal(hasCompleteAutomationEvidence({result:'no-verified-page',samples:[{expected:2,available:true}]}),false);
  assert.equal(hasCompleteAutomationEvidence({result:'experiment-error',samples:[]}),false);
  assert.equal(hasCompleteAutomationEvidence({result:'no-verified-page',samples:[2,5,3].map(expected=>({expected,available:true,controls:[]}))}),true);
});
