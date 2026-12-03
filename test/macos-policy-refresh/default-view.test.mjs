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
 assert.equal(policyViewSnapshot(lines.map(l=>l.text==='edge://policy/'?{...l,text:'about:blank'}:l)),null);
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
