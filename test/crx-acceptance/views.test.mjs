import test from 'node:test';
import assert from 'node:assert/strict';
import {closeExtensionViews,clickInstallLink} from './views.mjs';
test('closes every view of the installed extension, not other pages',async()=>{
 const closed=[];
 const pages=['chrome-extension://testid/src/welcome.html','chrome-extension://testid/status.html','chrome-extension://other/status.html','https://example.test/'].map(url=>({url:()=>url,close:async()=>closed.push(url)}));
 await closeExtensionViews({pages:()=>pages},'testid');
 assert.deepEqual(closed,pages.slice(0,2).map(p=>p.url()));
});
test('click uses normal browser link, bound to exact expected URL',async()=>{
 const actions=[];
 const page={url:()=> 'https://swordlab.dev/products/orna/download/ci/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/',locator:selector=>({click:async opts=>actions.push([selector,opts])})};
 await clickInstallLink(page,page.url());
 assert.equal(actions[0][0],'#install');
 await assert.rejects(()=>clickInstallLink(page,'https://other.test/'));
 assert.equal(actions.length,1);
});
