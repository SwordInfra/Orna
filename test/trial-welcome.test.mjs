import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {installTrialWelcome} from '../src/trial-welcome.mjs';

test('trial offer is hidden until verified gate; skip never signs in or activates',async()=>{
 const html=await readFile('src/trial-welcome.html','utf8');
 for(const enabled of [false,true]){
   const doc=new JSDOM(html).window.document;const calls=[],nav=[];
   assert.equal(doc.querySelector('#trial-card').hidden,true);
   const api={runtime:{sendMessage:async m=>{calls.push(m.type);return {ok:true,enabled};}}};
   await installTrialWelcome(doc,api,{navigate:path=>nav.push(path)});
   assert.deepEqual(calls,['billing-config']);
   if(enabled){
     assert.equal(doc.querySelector('#trial-card').hidden,false);
     doc.querySelector('#trial-skip').click();assert.deepEqual(nav,['library.html']);
     assert.deepEqual(calls,['billing-config']);
   }else assert.deepEqual(nav,['library.html']);
 }
});
test('trial offer describes existing entitlement without promising a trial on account signup',async()=>{
 const doc=new JSDOM(await readFile('src/trial-welcome.html','utf8')).window.document;
 const nav=[],calls=[];
 await installTrialWelcome(doc,{runtime:{sendMessage:async m=>{calls.push(m.type);return {ok:true,enabled:true};}}},{navigate:path=>nav.push(path)});
 assert.equal(doc.querySelector('.trial-copy').textContent,'登录后查看你的 Pro 试用权益。');
 assert.equal(doc.querySelector('#trial-start').textContent,'登录或注册');
 doc.querySelector('#trial-start').click();assert.deepEqual(nav,['account.html#trial']);assert.deepEqual(calls,['billing-config']);
});
