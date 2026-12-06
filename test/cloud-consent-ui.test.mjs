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
  panel.querySelector('button').click();await flush();
  assert.ok(calls.includes('consent'));assert.equal(panel.hidden,true);
  result={ok:true,state:'signed-out'};listener({[ACCOUNT_KEY]:{}},'local');assert.equal(panel.hidden,true);await flush();
  result={ok:true,state:'enabled',consentRequired:true};listener({[CLOUD_STATUS_KEY]:{}},'local');await flush();assert.equal(panel.hidden,false);
});

test('initial cloud sync shows only actionable temporary status, never a legacy-data notice',async()=>{
  const {document}=new JSDOM('<main><div id="reading-views"></div></main>').window;
  let result={ok:true,state:'enabled',consentRequired:false,syncState:'syncing',lastSyncAt:null},listener;
  const calls=[];
  const api={runtime:{sendMessage:async({type})=>{
    calls.push(type);
    if(type==='sync')result={...result,syncState:'success',lastSyncAt:123};
    return result;
  }},storage:{onChanged:{addListener:fn=>listener=fn}}};
  const panel=installLibraryConsent(document,api);
  const flush=()=>new Promise(r=>setTimeout(r,0));
  const update=async patch=>{result={...result,...patch};listener({[CLOUD_STATUS_KEY]:{}},'local');await flush();};
  await flush();
  assert.equal(panel.hidden,false);
  assert.equal(panel.querySelector('button').hidden,true);
  await update({syncState:'error'});
  assert.equal(panel.hidden,false);
  assert.equal(panel.querySelector('button').hidden,false);
  panel.querySelector('button').click();await flush();
  assert.ok(calls.includes('sync'));assert.equal(panel.hidden,true);
  await update({syncState:'syncing'});assert.equal(panel.hidden,true,'routine later sync stays quiet');
  await update({state:'signed-out',lastSyncAt:null});assert.equal(panel.hidden,true);
});

test('quota never creates a persistent records-page banner, even before first successful sync',async()=>{
 const {document}=new JSDOM('<main><div id="reading-views"></div></main>').window;
 const panel=installLibraryConsent(document,{runtime:{sendMessage:async()=>({ok:true,state:'enabled',consentRequired:false,lastSyncAt:null,syncState:'error',reason:'record_quota_exceeded'})},storage:{onChanged:{addListener(){}}}});
 await new Promise(r=>setTimeout(r,0));assert.equal(panel.hidden,true);assert.equal(panel.querySelector('a'),null);
});
