import test from 'node:test';
import assert from 'node:assert/strict';
import {updatePackagePresent,activeVersionRecorded} from './update-state.mjs';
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
