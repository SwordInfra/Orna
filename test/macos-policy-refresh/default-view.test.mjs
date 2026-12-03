import test from 'node:test';
import assert from 'node:assert/strict';
import {policyViewSnapshot, samePolicyView} from './default-view.mjs';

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
