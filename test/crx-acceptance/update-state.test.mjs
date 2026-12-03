import test from 'node:test';
import assert from 'node:assert/strict';
import {updatePackagePresent,activeVersionRecorded,activateStagedUpdate} from './update-state.mjs';
test('staged package is not equivalent to an active update',()=>{
 const state={directories:['0.0.56_0','0.0.57_0'],'Secure Preferences':{manifestVersion:'0.0.56',path:'id/0.0.56_0'}};
 assert.equal(updatePackagePresent(state,'0.0.57'),true);
 assert.equal(activeVersionRecorded(state,'0.0.57'),false);
 assert.equal(activeVersionRecorded(state,'0.0.56'),true);
});
test('active metadata recognizes full relative version path',()=>{
 assert.equal(activeVersionRecorded({Preferences:{path:'id/0.0.57_0'}},'0.0.57'),true);
 assert.equal(activeVersionRecorded({Preferences:{path:'id/0.0.570_0'}},'0.0.57'),false);
 assert.equal(updatePackagePresent({directories:['0.0.570_0']},'0.0.57'),false);
});
test('missing package or disabled extension cannot be accepted',()=>{
 assert.equal(updatePackagePresent({},'0.0.57'),false);
 assert.equal(activeVersionRecorded({'Secure Preferences':{manifestVersion:'0.0.57',disableReasons:[1]}},'0.0.57'),false);
});


test('direct activation requires a staged package and checks real runtime before and after one reload',async()=>{
 const version='0.0.65',events=[];let active=false;
 const fixture={version,processId:()=>123,read:async()=>({directories:[version+'_0']}),check:async v=>{events.push(['check',v]);return active;},reload:async()=>{events.push(['reload']);active=true;},wait:async fn=>assert.equal(await fn(),true)};
 assert.equal(await activateStagedUpdate(fixture),'extension-reload');
 assert.deepEqual(events,[['check',version],['reload'],['check',version]]);
 events.length=0;
 assert.equal(await activateStagedUpdate(fixture),'idle');
 assert.deepEqual(events,[['check',version]]);
 active=false;
 await assert.rejects(()=>activateStagedUpdate({...fixture,read:async()=>({directories:[]})}),/not staged/);
 await assert.rejects(()=>activateStagedUpdate({...fixture,reload:async()=>{},wait:async fn=>{if(!await fn())throw Error('not active');}}),/not active/);
 active=false;
 assert.equal(await activateStagedUpdate({...fixture,reload:async()=>{active=true;return false;}}),'idle');
 active=false;
 let pid=123;
 await assert.rejects(()=>activateStagedUpdate({...fixture,processId:()=>pid,reload:async()=>{active=true;pid++;}}),/process changed/);
});
