import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {installLibraryConsent,installPdfQuotaNotice} from '../src/cloud-consent-ui.mjs';
import {CLOUD_STATUS_KEY} from '../src/cloud-status.mjs';
import {PDF_STORAGE_KEY} from '../src/cloud-pdf-storage.mjs';
import {BOOK_INDEX} from '../src/record-store.mjs';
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

test('record quota remains actionable after earlier successful sync, with real subscription link',async()=>{
  const {document}=new JSDOM('<main><div id="reading-views"></div></main>').window;
  let result={ok:true,state:'enabled',lastSyncAt:100,syncState:'error',reason:'record_quota_exceeded'},listener;
  const panel=installLibraryConsent(document,{runtime:{sendMessage:async()=>result},storage:{onChanged:{addListener:fn=>listener=fn}}});
  const flush=()=>new Promise(r=>setTimeout(r,0));
  await flush();assert.equal(panel.hidden,false);
  assert.equal(panel.querySelector('a').href,'https://swordlab.dev/console/orna/subscription/');
  assert.equal(panel.querySelector('a').hidden,false);
  assert.equal(panel.querySelector('button').hidden,false);
  result={ok:true,state:'enabled',lastSyncAt:200,syncState:'success'};listener({[CLOUD_STATUS_KEY]:{}},'local');await flush();
  assert.equal(panel.hidden,true);
});

test('PDF quota banner ignores generic errors and clears on retry, record removal or account change',async()=>{
 const {document}=new JSDOM('<main><div id="reading-views"></div></main>').window;
 let result={ok:true,records:{a:{status:'error',reason:'transfer_failed'}}},listener;
 const panel=installPdfQuotaNotice(document,{runtime:{sendMessage:async()=>result},storage:{onChanged:{addListener:fn=>listener=fn}}});
 const flush=()=>new Promise(r=>setTimeout(r,0));
 await flush();assert.equal(panel.hidden,true);
 result.records.a.reason='storage_quota_exceeded';listener({[PDF_STORAGE_KEY]:{}},'local');await flush();
 assert.equal(panel.hidden,false);assert.match(panel.textContent,/空间/);
 assert.equal(panel.querySelector('a').href,'https://swordlab.dev/console/orna/subscription/');
 result.records={};listener({[BOOK_INDEX]:{}},'local');await flush();assert.equal(panel.hidden,true);
 result.records={b:{status:'error',reason:'storage_quota_exceeded'}};listener({[PDF_STORAGE_KEY]:{}},'local');await flush();assert.equal(panel.hidden,false);
 result={ok:true,records:{}};listener({[ACCOUNT_KEY]:{}},'local');assert.equal(panel.hidden,true);await flush();assert.equal(panel.hidden,true);
});
