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

test('foreground Install confirmation takes precedence over background review hint',()=>{
 const screen=lines(title,'Profile not installed. Double-click to review.','Are you sure you want to install','profile “Orna CRX Test edge”?','The author of this profile is unknown.','Install','Show Details','Cancel');
 assert.deepEqual(chooseAction(screen,title,'profile'),{type:'c',text:'Install',x:100,y:250});
});
test('split title across confirmation lines is recognized',()=>{
 const screen=lines('Are you sure you want to install profile “Orna','CRX Test edge”?','Install','Cancel');
 assert.equal(chooseAction(screen,title,'profile')?.text,'Install');
});
test('unrelated foreground confirmation does not match dimmed background title',()=>{
 const screen=lines(title,'Profile not installed. Double-click to review.','Are you sure you want to install','profile “Unrelated Profile”?','Install','Cancel');
 assert.equal(chooseAction(screen,title,'profile'),null);
});
