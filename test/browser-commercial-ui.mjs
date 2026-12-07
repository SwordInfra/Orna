import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

// Runs inside browser-account-isolation's disposable packaged MV3 context.
export async function testCommercialUI({context,control,origin,apiOrigin,fixture}){
 const url=name=>origin+'/src/'+name+'.html';
 const shot=async(page,name)=>{
  if(!process.env.ORNA_UI_SCREENSHOTS)return;
  await mkdir(process.env.ORNA_UI_SCREENSHOTS,{recursive:true});
  await page.screenshot({path:join(process.env.ORNA_UI_SCREENSHOTS,'commercial-'+name+'.png'),animations:'disabled'});
 };
 const theme=async(page,value)=>{
  await control.evaluate(uiTheme=>chrome.storage.local.set({uiTheme}),value);
  await page.waitForFunction(value=>document.documentElement.dataset.theme===value,value);
 };
 const send=()=>control.evaluate(async()=>{
  const {send}=await import(chrome.runtime.getURL('src/_test-library-access.mjs'));
  return send({namespace:'orna-cloud',type:'sync'});
 });
 // The manual sync command may return the cached snapshot while an
 // automatic synchronization owns the queue. Wait for a completed, successful
 // reconciliation with the requested mode, not the first response.
 async function syncReady(){
  const deadline=Date.now()+30000;
  let last;
  while(Date.now()<deadline){
   last=await send();
   if(last.ok&&last.state==='enabled'&&last.mode==='orna_cloud'&&last.syncState==='success'&&last.lastSyncAt&&!last.consentRequired&&!last.reason)return last;
   await delay(250);
  }
  const snapshot=await control.evaluate(async()=>{
   const {storage}=await import(chrome.runtime.getURL('src/_test-library-access.mjs'));
   const values=await (await storage()).get(['ornaCloudProgressV1','ornaCloudLibraryV1','ornaCloudSyncStatusV1']);
   return {mode:values.ornaCloudProgressV1?.mode,catalogMode:values.ornaCloudLibraryV1?.mode,status:values.ornaCloudSyncStatusV1,consentRequired:values.ornaCloudLibraryV1?.consentRequired};
  });
  assert.fail('Cloud readiness did not converge: '+JSON.stringify({last,snapshot,requests:fixture.recentRequests}));
 }
 const saved=()=>control.evaluate(async()=>{
  const {records}=await import(chrome.runtime.getURL('src/_test-library-access.mjs'));
  return (await (await records()).list()).books;
 });
 await control.evaluate(async()=>{
  await chrome.runtime.sendMessage({namespace:'swordlab-account',type:'logout'});
  await chrome.storage.local.set({uiLanguage:'zh-CN',uiTheme:'light'});
 });
 const offer=await context.newPage();
 fixture.flags={enabled:false};
 await offer.goto(url('trial-welcome'));await offer.waitForURL(url('library'));
 fixture.flags={enabled:true};
 await offer.goto(url('trial-welcome'));await offer.locator('#trial-card').waitFor();
 await shot(offer,'welcome-light');await theme(offer,'dark');await shot(offer,'welcome-dark');
 await offer.locator('#trial-skip').click();await offer.waitForURL(url('library'));
 await offer.locator('#category-filter .category-trigger').waitFor();
 assert.equal(fixture.counts.posts,0);
 assert.equal(await offer.evaluate(async()=>Boolean((await chrome.storage.local.get('swordlabAccountCredential')).swordlabAccountCredential)),false);
 await offer.locator('[data-view="add"]').click();
 await offer.locator('#online-url').fill(apiOrigin+'/commercial-guest');
 await offer.locator('#link-submit').click();
 await offer.waitForFunction(()=>document.querySelector('#online-url').value===''&&document.querySelector('#link-submit').disabled);
 assert.ok((await saved()).some(b=>b.url.endsWith('/commercial-guest')));
 await offer.close();
 const account=await context.newPage();await account.goto(url('trial-welcome'));await account.locator('#trial-card').waitFor();
 await account.locator('#trial-start').click();await account.waitForURL(url('account')+'#trial');
 await account.locator('#account-login').waitFor();assert.equal(fixture.counts.posts,0);
 // The separate browser-account-tab suite tests real authorization callback.
 // Inject the isolated fixture identity here to exercise real billing pages.
 await control.evaluate(()=>chrome.storage.local.set({
  swordlabAccountCredential:{user:{id:'D',name:'D',email:'D@test.invalid'},token:'d'.repeat(43),refreshToken:'r'.repeat(43),scope:'device:D',deviceId:'D',expiresAt:Date.now()+3600000},
  ornaAccountAccessEpoch:'commercial-d'
 }));
 // The server creates the trial during first email verification. The client
 // only observes this already-active entitlement after authentication.
 fixture.setPlan('pro','trial','active');
 await account.reload();await account.locator('#account-subscription').waitFor();
 assert.equal(await account.locator('#account-plan').textContent(),'Pro');
 assert.equal(fixture.counts.posts,0);assert.equal(await account.locator('#account-start-trial').count(),0);
 await shot(account,'trial-dark');await theme(account,'light');await shot(account,'trial-light');
 for(const [plan,source,status] of [['plus','admin_grant','active'],['pro','subscription','active'],['free','free','expired'],['free','free','not_started']]){
  fixture.setPlan(plan,source,status);await account.reload();await account.locator('#account-subscription').waitFor();
  assert.equal(await account.locator('#account-plan').textContent(),{plus:'Plus',pro:'Pro',free:'Free'}[plan]);
  assert.equal(await account.locator('#account-start-trial').count(),0);
  await shot(account,plan+'-'+source+'-'+status);
 }
 fixture.flags={blocked:true};await account.reload();await account.locator('#account-manage-devices').waitFor();
 assert.equal(await account.locator('#account-subscription').isVisible(),false);await shot(account,'device-limit');
 fixture.flags={blocked:false,offline:true};await account.reload();
 await account.waitForFunction(()=>document.querySelector('#account-status').dataset.tone==='error');
 assert.equal(await account.locator('#account-subscription').isVisible(),false);
 fixture.flags={offline:false,enabled:false};await account.reload();
 await account.locator('#account-profile').waitFor();
 await account.waitForFunction(()=>!document.querySelector('#account-logout').disabled);
 assert.equal(await account.locator('#account-subscription').isVisible(),false);
 fixture.flags={enabled:true,mode:'orna_cloud',quota:'none'};fixture.setPlan('plus','admin_grant','active');
 await account.close();
 const library=await context.newPage();await library.goto(url('library'));
 await library.locator('#category-filter .category-trigger').waitFor();
 await syncReady();
 fixture.flags={quota:'records'};
 await library.locator('[data-view="add"]').click();
 await library.locator('#online-url').fill(apiOrigin+'/record-quota.pdf');await library.locator('#link-submit').click();
 await library.locator('#add-toast[data-kind="warning"]').waitFor({timeout:45000});
 assert.ok(fixture.counts.recordRejects>0);
 assert.match(await library.locator('[data-toast-detail]').textContent(),/数量已达上限/);
 await shot(library,'record-quota-light');
 await library.locator('[data-view="records"]').click();assert.equal(await library.locator('#add-toast').isVisible(),false);
 assert.equal(await library.locator('.library-consent:not([hidden])').count(),0);
 const popup=await context.newPage();await popup.setViewportSize({width:420,height:430});await popup.goto(url('popup'));
 await popup.locator('#add-mode-toggle').waitFor();await popup.locator('#add-mode-toggle').click();
 await popup.locator('#online-url').fill(apiOrigin+'/popup-quota.pdf');await popup.locator('#add-current').click();
 await popup.locator('#add-current.is-local-only').waitFor({timeout:45000});
 assert.equal(await popup.locator('#add-current').textContent(),'已添加到本地');
 assert.equal(await popup.locator('#add-current').isDisabled(),true);
 await shot(popup,'popup-record-quota-light');await theme(popup,'dark');await shot(popup,'popup-record-quota-dark');
 await popup.locator('#add-quota-feedback button').click();assert.equal(await popup.locator('#add-quota-feedback').isVisible(),false);
 await popup.locator('[data-view="records"]').click();assert.equal(await popup.locator('.library-consent:not([hidden])').count(),0);
 await popup.close();
 // Release the record limit and reconcile the previously rejected records
 // before isolating the storage-only case. This also keeps asynchronous
 // archive work for earlier additions from obscuring the new result.
 fixture.flags={quota:'none'};await syncReady();
 const deadline=Date.now()+30000;
 let recovered=false;
 while(Date.now()<deadline){
  recovered=await control.evaluate(async()=>{
   const {records,storage}=await import(chrome.runtime.getURL('src/_test-library-access.mjs'));
   const {books}=await (await records()).list();
   const {ornaPdfStorageV1:pdf}=await (await storage()).get('ornaPdfStorageV1');
   const old=books.filter(b=>/\/(record|popup)-quota\.pdf$/.test(b.url));
   return old.length===2&&old.every(b=>pdf?.records?.[b.id]?.status==='stored');
  });
  if(recovered)break;
  await send();await delay(250);
 }
 assert.ok(recovered,'prior quota-rejected records recovered before storage scenario');
 fixture.flags={quota:'storage'};
 await library.locator('[data-view="add"]').click();
 await library.locator('#online-url').fill(apiOrigin+'/storage-quota.pdf');await library.locator('#link-submit').click();
 await library.locator('#add-toast[data-kind="warning"]').waitFor({timeout:45000});
 assert.match(await library.locator('[data-toast-detail]').textContent(),/空间不足/);assert.ok(fixture.counts.storageRejects>0);
 await shot(library,'storage-quota-dark');
 await library.locator('[data-view="records"]').click();assert.equal(await library.locator('.library-consent:not([hidden])').count(),0);
 assert.ok((await saved()).some(b=>b.url.endsWith('/storage-quota.pdf')));
 assert.equal(fixture.counts.posts,0);
 await library.close();
 console.log('PASS real packaged commercial UI: gate off, Free skip, explicit trial, paid/complimentary/expired plans, offline, device limit, record and PDF quota feedback');
}
