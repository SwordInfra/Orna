import test from 'node:test';
import assert from 'node:assert/strict';
import {chooseAction,chooseProfileAction,chooseBrowserAction} from './profile-ui.mjs';
const lines=(...texts)=>texts.map((text,i)=>({text,x:100,y:i*30+100}));
const title='Orna CRX Test edge';
test('review downloaded test profile by double click',()=>{
 assert.deepEqual(chooseAction(lines(title,'Profile not installed. Double-click to review.'),title,'profile'),{type:'dc',text:title,x:100,y:100});
});
test('review the exact downloaded profile when Vision misses the small review hint',()=>{
 const panel=['System Settings Edit','Protile Downloaded','> Device Management','Work or School Account','Sign In...'];
 for(const name of [title,'Orna CRX Test chrome']){
  const screen=lines(...panel,name);
  assert.deepEqual(chooseAction(screen,name,'profile'),{type:'dc',...screen.at(-1)});
 }
 for(const texts of [
  [...panel,title+' copy'],[...panel,'Orna CRX Test chrome'],[title],
  ['System Settings','Device Management',title],['Downloaded','Device Management',title],
  ['System Settings','Downloaded',title],[...panel,title,'Show Details','Cancel'],
  [...panel,title,'Are you sure you want to install profile “Other”?']
 ])assert.equal(chooseAction(lines(...texts),title,'profile'),null);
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

test('recognizes final consent when full-screen Vision omits the bold profile title',()=>{
 const screen=lines('System Settings','Device Management','Downloaded','The author of this profile is unknown.','Make sure you trust the sender before','installing.','Install','Show Details','Cancel');
 assert.equal(chooseAction(screen,title,'profile',{reviewedTitle:title})?.text,'Install');
 assert.equal(chooseAction(screen,title,'profile'),null);
 assert.equal(chooseAction(screen,title,'profile',{reviewedTitle:'Other'}),null);
});
test('an explicit different foreground title always rejects even after reviewing test profile',()=>{
 const screen=lines('Are you sure you want to install profile “Other profile”?','The author of this profile is unknown.','Install','Show Details','Cancel');
 assert.equal(chooseAction(screen,title,'profile',{reviewedTitle:title}),null);
});
test('review state cannot authorize a different dialog',()=>{
 assert.equal(chooseAction(lines('System Settings','Install','Cancel'),title,'profile',{reviewedTitle:title}),null);
});

test('only the exact CI fixture HTTPS origin can trigger the install click',()=>{
 const origin='swordlab.dev',path='/products/orna/download/ci/'+'a'.repeat(32)+'/';
 const state={expectedHost:origin,expectedPath:path};
 assert.equal(chooseAction(lines(origin+path,'Install test extension'),title,'install-link',state)?.text,'Install test extension');
 for(const wrong of ['example.com'+path,origin+'/products/orna/download/ci/'+'b'.repeat(32)+'/',origin+'.evil.example'+path])assert.equal(chooseAction(lines(wrong,'Install test extension'),title,'install-link',state),null);
});

test('zoomed review reads the Install button omitted from desktop OCR and checks the profile again',()=>{
 const review=lines('System Settings','Device Management','Are you sure you want to install this profile?',title,'Cance');
 const dialog=lines('Are you sure you want to install this profile?',title,'Install…','Ignore','Cancel');
 const lookup=(full,detail)=>chooseProfileAction(full,title,{},()=>detail);
 assert.deepEqual(lookup(review,dialog),{type:'c',...dialog[2]});
 assert.equal(lookup(review,lines('Other Profile','Install…')),null);
 assert.equal(lookup(review,lines(title,'Ignore','Cancel')),null);
 assert.equal(lookup(lines('Are you sure you want to install profile “Other”?',title,'Install'),dialog),null);
});
test('foreground profile confirmation vetoes a matching background row',()=>{
 const full=lines('System Settings',title,'The author of this profile is unknown.','Install');
 const other=lines('Are you sure you want to install profile “Different”?','Install','Cancel');
 assert.equal(chooseProfileAction(full,title,{reviewedTitle:title},()=>other),null);
});

test('read the browser dialog around the test title when Vision merges the button labels',()=>{
 for(const name of ['OrnaCI-E','OrnaCI-C']){
  const header='Add "'+name+'"?';
  const desktop=lines('Downloads',header,'cancel Aaa cxiension');
  const dialog=lines(header,'Cancel','Add Extension');
  const click=chooseBrowserAction(desktop,name,anchor=>{
   assert.deepEqual(anchor,desktop[1]);
   return dialog;
  });
  assert.deepEqual(click,{type:'c',...dialog[2]});
  assert.equal(chooseBrowserAction(desktop,name,()=>lines('Other Extension','Add Extension')),null);
  assert.equal(chooseBrowserAction(desktop,name,()=>lines(header,'Cancel Add Extension')),null);
  assert.equal(chooseBrowserAction(lines('Other Extension','Add Extension'),name,()=>dialog),null);
 }
});
test('a misread Chrome heading can locate the crop but cannot authorize a click',()=>{
 const title='OrnaCI-C';
 const desktop=lines('Add "OrnaC-C"?','Cancel','Add extension');
 const detail=lines('Add "OrnaCI-C"?','Cancel','Add extension');
 assert.deepEqual(chooseBrowserAction(desktop,title,()=>detail),{type:'c',...detail[2]});
 assert.equal(chooseBrowserAction(desktop,title,()=>desktop),null);
 assert.equal(chooseBrowserAction(desktop,title,()=>lines('Add "Other"?','Add extension')),null);
});

test('recognize truncated review ellipses without matching other actions or profiles',()=>{
 const review=lines('Are you sure you want to install this profile?',title,'Cancel');
 for(const label of ['Install…','Install...','Install..','Install.','Install …']){
  const detail=lines(title,label,'Ignore','Cancel');
  assert.deepEqual(chooseProfileAction(review,title,{},()=>detail),{type:'c',...detail[1]});
  assert.equal(chooseAction(lines('Another profile',label),title,'profile'),null);
 }
 for(const label of ['Uninstall..','Install now','Install.. Cancel','Ignore','Cancel'])
  assert.equal(chooseAction(lines(title,label),title,'profile'),null);
});

test('Chrome 159 clipped heading only locates the confirmation crop (run 51615347503)',()=>{
 const name='OrnaCI-C';
 const desktop=lines('5 Orna Cl fixture','dd "OrnaC-e"?','Read your browsing history','Cancel','Add extension');
 const header='Add "OrnaCI-C"?';
 const detail=lines(header,'Cancel','Add extension');
 assert.deepEqual(chooseBrowserAction(desktop,name,anchor=>{
  assert.equal(anchor,desktop[1]);
  return detail;
 }),{type:'c',...detail[2]});
 for(const crop of [desktop,lines('Add "OrnaCI-E"?','Cancel','Add extension'),
  lines('Add "OrnaCI-Copy"?','Cancel','Add extension'),lines('OrnaCI-C','Cancel','Add extension'),
  lines(header,'Add extension'),lines(header,'Cancel','Add'),lines(header,'Cancel Add extension'),
  lines(header,'Cancel','Add extension','Add extension')])
  assert.equal(chooseBrowserAction(desktop,name,()=>crop),null);
 assert.equal(chooseBrowserAction(lines('dd "Other"?','Cancel','Add extension'),name,()=>detail),null);
 assert.equal(chooseBrowserAction(desktop,'OrnaCI-E',()=>lines('Add "OrnaCI-E"?','Cancel','Add extension')),null);
});
