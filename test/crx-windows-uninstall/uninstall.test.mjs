import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {verifyNativeRemoval,extensionDetailsUrl} from './uninstall.mjs';

const id='c'.repeat(32);
test('removal opens only an exact disposable extension details URL',()=>{
 assert.equal(extensionDetailsUrl(id),'edge://extensions/?id='+id);
 for(const invalid of ['','a'.repeat(31),'a'.repeat(31)+'q',id+'&remove=1'])assert.throws(()=>extensionDetailsUrl(invalid),/identity/);
});
test('native removal requires UI confirmation, revoked policies, unchanged unrelated policy and restart persistence',async()=>{
 const calls=[];let present=true,revoked=false,restarted=false;
 const fixture={
  installed:async()=>present,
  clickRemove:async()=>{calls.push('click');},
  confirmRemove:async()=>{calls.push('confirm');present=false;return true;},
  wait:async (probe,ms,label)=>assert.ok(await probe(),label),
  seedUnrelated:async()=>calls.push('seed'),
  revoke:async()=>{calls.push('revoke');revoked=true;},
  checkRegistry:async()=>{assert.ok(revoked);calls.push('registry');},
  restart:async()=>{calls.push('restart');restarted=true;},
  policyAbsent:async()=>restarted&&revoked,
  verifyGone:async()=>!present&&restarted
 };
 await verifyNativeRemoval(fixture);
 assert.deepEqual(calls,['click','confirm','seed','revoke','registry','restart','registry']);
 await assert.rejects(()=>verifyNativeRemoval({...fixture,installed:async()=>false}),/not installed/);
 present=true;revoked=false;restarted=false;
 await assert.rejects(()=>verifyNativeRemoval({...fixture,confirmRemove:async()=>false}),/confirmation/);
 present=true;revoked=false;restarted=false;
 await assert.rejects(()=>verifyNativeRemoval({...fixture,checkRegistry:async()=>{throw Error('foreign policy changed');}}),/foreign policy changed/);
 present=true;revoked=false;restarted=false;
 await assert.rejects(()=>verifyNativeRemoval({...fixture,verifyGone:async()=>false}),/restart/);
});
test('Windows harness uses browser UI and preserves exact foreign sentinel, not a forced extension removal API',()=>{
 const run=readFileSync('test/crx-windows-uninstall/run.mjs','utf8');
 const adapter=readFileSync('test/crx-windows-uninstall/uninstall.mjs','utf8');
 const ps=readFileSync('test/crx-windows-uninstall/uninstall-policy.ps1','utf8');
 assert.match(run,/enterStage\('windows-uninstall'\)/);
 assert.match(run,/uninstallConfirmed=true/);
 assert.match(adapter,/getByRole\('button'/);
 assert.doesNotMatch(adapter,/developerPrivate|management\.uninstall|Preferences|rmSync/);
 assert.match(ps,/ShowHomeButton/);
 assert.match(ps,/Remove-ItemProperty/);
 assert.match(ps,/refuse cleanup/i);
 assert.match(ps,/ExtensionInstallSources/);
 assert.match(ps,/ExtensionInstallAllowlist/);
});

test('Edge detail removal accepts exactly labelled links as well as buttons and ignores unrelated actions',async()=>{
 const {removalLabel,findRemovalControl}=await import('./uninstall.mjs');
 const label=removalLabel('OrnaCI-E');
 for(const text of ['Remove','Remove extension','Remove from Microsoft Edge','Remove from Edge','Remove OrnaCI-E','Remove OrnaCI-E from Microsoft Edge'])assert.match(text,label);
 for(const text of ['Remove all','Remove another extension','Remove permissions','Remove OrnaCI-E data'])assert.doesNotMatch(text,label);
 function fixture(buttons,links,plain){
  const loc=values=>({filter:()=>loc(values.filter(v=>v.visible!==false)),count:async()=>values.length,first:()=>loc(values.slice(0,1)),evaluate:async fn=>fn(values[0]),or:other=>loc([...values,...other.values]),values});
  return {
   getByRole:(role,{name})=>loc((role==='button'?buttons:links).filter(v=>name.test(v.text))),
   getByText:pattern=>loc(plain.filter(v=>pattern.test(v.text)))
  };
 }
 const link={text:'Remove from Microsoft Edge'},hidden={text:'Remove',visible:false},unrelated={text:'Remove permissions'};
 assert.equal((await findRemovalControl(fixture([hidden,unrelated],[link],[]),label)).values[0],link);
 await assert.rejects(()=>findRemovalControl(fixture([{text:'Remove'}],[link],[]),label),/Ambiguous/);
 assert.equal(await findRemovalControl(fixture([],[],[unrelated]),label),null);
 const plain={text:'Remove',closest:()=>({}),ownerDocument:{defaultView:{getComputedStyle:()=>({cursor:'pointer'})}}};
 assert.equal((await findRemovalControl(fixture([],[],[plain]),label)).values[0],plain);
 const staticText={text:'Remove',closest:()=>null,ownerDocument:{defaultView:{getComputedStyle:()=>({cursor:'auto'})}}};
 // Real Edge 158 exposes the action as plain accessibility text; its
 // custom component is not an anchor/button and need not set cursor:pointer.
 assert.equal((await findRemovalControl(fixture([],[],[staticText]),label)).values[0],staticText);
 await assert.rejects(()=>findRemovalControl(fixture([],[],[plain,staticText]),label),/Ambiguous/);
});


test('closed-shadow fallback uses only a unique exact AX text node from the current page',async()=>{
 const {uniqueAxRemovalText,removalLabel}=await import('./uninstall.mjs');
 const label=removalLabel('OrnaCI-E');
 const node=(name,id,role='StaticText',ignored=false)=>({name:{value:name},role:{value:role},ignored,backendDOMNodeId:id});
 const remove=node('Remove',17);
 assert.equal(uniqueAxRemovalText([node('Remove permissions',3),node('Remove',5,'InlineTextBox'),node('Remove',8,'StaticText',true),remove],label),17);
 assert.equal(uniqueAxRemovalText([node('Remove all',3)],label),null);
 assert.equal(uniqueAxRemovalText([node('Remove',undefined)],label),null);
 assert.throws(()=>uniqueAxRemovalText([remove,node('Remove',19)],label),/Ambiguous/);
});

test('extension list removal is scoped to the exact disposable card, never another extension',async()=>{
 const {uniqueAxCardRemovalText,removalLabel}=await import('./uninstall.mjs');
 const ax=(nodeId,role,name,backendDOMNodeId,childIds=[])=>({nodeId,role:{value:role},name:{value:name},backendDOMNodeId,childIds});
 const nodes=[
  ax('1','listitem','',1,['2','3']),
  ax('2','image','Google Docs Offline extension icon',2),
  ax('3','StaticText','Remove',3),
  ax('4','listitem','',4,['5','6','7']),
  ax('5','image','OrnaCI-E extension icon',5),
  ax('6','StaticText','OrnaCI-E',6),
  ax('7','StaticText','Remove',7)
 ];
 assert.equal(uniqueAxCardRemovalText(nodes,'OrnaCI-E',removalLabel('OrnaCI-E')),7);
 assert.equal(uniqueAxCardRemovalText(nodes,'Not installed',removalLabel('Not installed')),null);
 assert.throws(()=>uniqueAxCardRemovalText([...nodes,ax('8','listitem','',8,['9','10']),ax('9','image','OrnaCI-E extension icon',9),ax('10','StaticText','Remove',10)],'OrnaCI-E',removalLabel('OrnaCI-E')),/Ambiguous/);
 assert.throws(()=>uniqueAxCardRemovalText(nodes.map(n=>n.nodeId==='4'?{...n,childIds:[...n.childIds,'3']}:n),'OrnaCI-E',removalLabel('OrnaCI-E')),/Ambiguous/);
});
