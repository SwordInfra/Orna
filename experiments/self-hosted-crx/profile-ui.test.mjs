import test from 'node:test';
import assert from 'node:assert/strict';
import {chooseAction} from './profile-ui.mjs';
const lines=(...texts)=>texts.map((text,i)=>({text,x:100,y:i*30+100}));
const title='Orna CRX Test edge';
test('review downloaded test profile by double click',()=>{
 assert.deepEqual(chooseAction(lines(title,'Profile not installed. Double-click to review.'),title,'profile'),{type:'dc',text:title,x:100,y:100});
});
test('click Install only with test title visible',()=>{
 assert.equal(chooseAction(lines(title,'Install...'),title,'profile').type,'c');
 assert.equal(chooseAction(lines('Other profile','Install'),title,'profile'),null);
});
test('browser native confirmation must identify test extension',()=>{
 assert.equal(chooseAction(lines(title,'Add extension'),title,'browser').type,'c');
 assert.equal(chooseAction(lines('Add extension'),title,'browser'),null);
});
