import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {installLibraryConsent} from '../src/cloud-consent-ui.mjs';
import {CLOUD_STATUS_KEY} from '../src/cloud-status.mjs';
import {ACCOUNT_KEY} from '../src/account-client.mjs';
test('records banner requires explicit consent and disappears for an already-consented account',async()=>{
  const {document}=new JSDOM('<main><div id="reading-views"></div></main>').window;
  let result={ok:true,state:'enabled',consentRequired:true,syncState:'success'},listener;
  const calls=[];
  const api={runtime:{sendMessage:async({type})=>{
    calls.push(type);
    if(type==='consent')result={...result,consentRequired:false};
    return result;
  }},storage:{onChanged:{addListener:fn=>listener=fn}}};
  const panel=installLibraryConsent(document,api);
  const flush=()=>new Promise(r=>setTimeout(r,0));
  await flush();assert.equal(panel.hidden,false);assert.deepEqual(calls,['snapshot']);
  assert.equal(panel.querySelector('img').getAttribute('src'),'assets/orna-cloud.svg');
  panel.querySelector('button').click();await flush();
  assert.ok(calls.includes('consent'));assert.equal(panel.hidden,true);
  result={ok:true,state:'signed-out'};listener({[ACCOUNT_KEY]:{}},'local');assert.equal(panel.hidden,true);await flush();
  result={ok:true,state:'enabled',consentRequired:true};listener({[CLOUD_STATUS_KEY]:{}},'local');await flush();assert.equal(panel.hidden,false);
});
