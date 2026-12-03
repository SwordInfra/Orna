import test from 'node:test';
import assert from 'node:assert/strict';
import {policyViewSnapshot, samePolicyView, shouldPreparePolicyTab} from './default-view.mjs';

const lines=[
 {text:'Edge',x:60,y:12},
 {text:'Policies',x:220,y:67},
 {text:'edge://policy/',x:170,y:107},
 {text:'Policies',x:100,y:170},
 {text:'Reload Policies',x:116,y:215},
 {text:'Export to JSON',x:247,y:215}
];
test('requires the existing policy tab and both genuine policy controls',()=>{
 assert.deepEqual(policyViewSnapshot(lines),{tabs:['Policies']});
 assert.equal(policyViewSnapshot(lines.filter(l=>l.text!=='Reload Policies')),null);
 assert.deepEqual(policyViewSnapshot(lines.filter(l=>l.text!=='edge://policy/')),{tabs:['Policies']});
});
test('rejects changed visible tabs or native windows',()=>{
 const before={view:policyViewSnapshot(lines),windows:[1]};
 const after={view:policyViewSnapshot([...lines,{text:'New tab',x:420,y:67}]),windows:[1]};
 assert.equal(samePolicyView(before,after),false);
 assert.equal(samePolicyView(before,{...before,windows:[1,2]}),false);
 assert.equal(samePolicyView(before,{...before,view:null}),false);
 assert.equal(samePolicyView(before,{...before,windows:[1]}),true);
});

test('recognizes the ordinary first-run new tab without treating it as the policy observer',()=>{
 const blank=[
  {text:'Edge',x:60,y:12},
  {text:'New tab',x:200,y:67},
  {text:'Import favorites',x:90,y:142},
  {text:'Search the web',x:450,y:250}
 ];
 assert.equal(shouldPreparePolicyTab(blank),true);
 assert.equal(shouldPreparePolicyTab(lines),false);
 assert.equal(shouldPreparePolicyTab(blank.filter(l=>l.text!=='Edge')),false);
 assert.equal(shouldPreparePolicyTab([...blank,{text:'Are you sure you want to open it?',x:500,y:270}]),false);
});

test('locates the actual blank address bar in both observed window positions',async()=>{
 const {newTabAddressPoint}=await import('./default-view.mjs');
 const firstRun=[
  {text:'Edge',x:70,y:13},
  {text:'New Tab',x:227,y:89},
  {text:'Chat',x:997,y:129},
  {text:'Ca Import favorites',x:156,y:164},
  {text:'Search the web',x:360,y:283}
 ];
 assert.deepEqual(newTabAddressPoint(firstRun),{x:387,y:129});
 assert.deepEqual(newTabAddressPoint(firstRun.map(l=>l.y>30?{...l,y:l.y-22}:l)),{x:387,y:107});
 assert.equal(newTabAddressPoint(firstRun.filter(l=>l.text!=='Chat')),null);
 assert.equal(newTabAddressPoint([...firstRun,{text:'Cancel',x:133,y:626},{text:'Open',x:856,y:559}]),null);
 assert.equal(newTabAddressPoint(lines),null);
});

test('observer navigation submits the fixed URL even when address OCR is incomplete',async()=>{
 const {preparePolicyObserver}=await import('./default-view.mjs');
 const actions=[];
 const address={x:365,y:108};
 await preparePolicyObserver({
  address,
  assertForeground:()=>actions.push('foreground'),
  click:point=>actions.push(point),
  type:value=>actions.push(value),
  capture:async()=>{actions.push('capture');return [{text:'edge://policy/|',x:193,y:108}];},
  submit:()=>actions.push('return')
 });
 assert.deepEqual(actions,['foreground',address,'edge://policy/','capture','foreground','return']);
});

test('real policy page is recognizable when OCR misses the omnibox or appends its icon',()=>{
 const actual=[
  {text:'Edge',x:70,y:13},
  {text:'Policies',x:202,y:67},
  {text:'e edge://policy',x:173,y:107},
  {text:'Chat',x:975,y:107},
  {text:'Policies',x:120,y:179},
  {text:'Reload Policies',x:143,y:247},
  {text:'Export to JSON',x:270,y:247},
  {text:'Microsoft Edge Policies',x:174,y:437}
 ];
 assert.deepEqual(policyViewSnapshot(actual),{tabs:['Policies']});
 assert.deepEqual(policyViewSnapshot(actual.filter(l=>!l.text.includes('edge://'))),{tabs:['Policies']});
 assert.equal(policyViewSnapshot(actual.filter(l=>l.text!=='Export to JSON')),null);
 assert.equal(policyViewSnapshot(actual.map(l=>l.text==='Policies'&&l.y===67?{...l,text:'New Tab'}:l)),null);
});

test('replays the actual failing full-screen OCR evidence from CI 47099894171',async()=>{
 const {readFile}=await import('node:fs/promises');
 const {policyControls}=await import('./default-view.mjs');
 const actual=JSON.parse(await readFile(new URL('./fixtures/ci-47099894171-policy-view.json',import.meta.url),'utf8'));
 assert.deepEqual(policyViewSnapshot(actual),{tabs:['Policies']});
 assert.deepEqual(policyControls(actual).exportButton,{text:'Export to JSON',x:269,y:249});
 const plain=actual.map(l=>l.text==='¿ Policies'?{...l,text:'Policies'}:l);
 assert.equal(samePolicyView({view:policyViewSnapshot(actual),windows:[11]},{view:policyViewSnapshot(plain),windows:[11]}),true);
 const extra=[...actual,{text:'New Tab',x:485,y:67}];
 assert.equal(samePolicyView({view:policyViewSnapshot(actual),windows:[11]},{view:policyViewSnapshot(extra),windows:[11]}),false);
});
