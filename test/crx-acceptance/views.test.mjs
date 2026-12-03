import test from 'node:test';
import assert from 'node:assert/strict';
import {closeExtensionViews,clickInstallLink,clickExtensionUpdateLink} from './views.mjs';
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


test('extension-only CRX link must originate in the same installed identity and target the exact signed fixture',async()=>{
 const id='a'.repeat(32),url='https://assets.swordlab.dev/orna/crx-ci/'+'b'.repeat(32)+'/Orna-0.0.66.crx';
 let location='chrome-extension://'+id+'/status.html',href=url,clicks=0;
 const page={url:()=>location,locator:selector=>({getAttribute:async name=>{assert.equal(selector,'#direct-update');assert.equal(name,'href');return href;},click:async()=>{clicks++;}})};
 await clickExtensionUpdateLink(page,id,url);
 assert.equal(clicks,1);
 location='https://swordlab.dev/products/orna/download/';
 await assert.rejects(()=>clickExtensionUpdateLink(page,id,url),/source/);
 location='chrome-extension://'+id+'/status.html';href='https://example.test/Orna-0.0.66.crx';
 await assert.rejects(()=>clickExtensionUpdateLink(page,id,url),/target/);
 assert.equal(clicks,1);
});
