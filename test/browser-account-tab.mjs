// Real extension tab and messaging APIs; website, account server and native
// distribution metadata are simulated.
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {mkdtemp,cp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const root=await mkdtemp(join(tmpdir(),'orna-account-tab-'));
const extension=join(root,'extension'),src=join(extension,'src');
let context;
try{
 // Copy the production module tree, not a hand-maintained import allowlist.
 // The isolated worker simulates account service and distribution metadata.
 await cp(new URL('../src/',import.meta.url),src,{recursive:true});
 await writeFile(join(extension,'manifest.json'),JSON.stringify({manifest_version:3,name:'Orna account tab fixture',version:'1.0.0',permissions:['tabs','storage','identity'],externally_connectable:{matches:['https://swordlab.dev/products/orna/download/*']},background:{service_worker:'src/background.js',type:'module'}}));
 await writeFile(join(src,'background.js'),`import {installAccountBackground} from './account-background.mjs';
 import {verifyWebInstall} from './web-install.mjs';
 // Simulate supported signed distribution metadata, OS and branded UA on
 // Linux headless Chromium; keep the real external sender and tab APIs.
 const installApi={tabs:chrome.tabs,runtime:{
  id:chrome.runtime.id,getURL:path=>chrome.runtime.getURL(path),
  getManifest:()=>({...chrome.runtime.getManifest(),key:'fixture',update_url:'https://assets.swordlab.dev/orna/crx/update.xml'}),
  getPlatformInfo:async()=>({os:'mac'})
 }};
 chrome.runtime.onMessageExternal.addListener((message,sender,reply)=>{
  globalThis.lastInstallMessage={type:message.type,frameId:sender.frameId,url:sender.url,tabId:sender.tab?.id,origin:sender.origin};
  verifyWebInstall(installApi,message,sender,{userAgent:'Chrome/158'}).then(result=>{
   globalThis.lastInstallMessage.result=result;
   reply(result);
  },()=>reply({ready:false}));
  return true;
 });
 installAccountBackground(chrome,()=>{},async (url,options)=>{
  if(url.endsWith('/token')){
   const body=JSON.parse(options.body);
   if(body.code!=='c'.repeat(43)||!body.code_verifier)throw Error('Invalid fixture request');
   return Response.json({token_type:'Bearer',access_token:'t'.repeat(43),expires_at:Date.now()+60000});
  }
  if(url.endsWith('/me'))return Response.json({user:{id:'fixture',name:'Reader',email:'reader@example.test'}});
  if(url.endsWith('/logout'))return Response.json({ok:true});
  throw Error('Unexpected request');
 });`);
 // Preserve the production Account UI, bypassing only the schema startup gate.
 const accountHtml=await readFile(join(src,'account.html'),'utf8');
 await writeFile(join(src,'account-navigation.html'),accountHtml.replace('account-page-entry.mjs','account-page.mjs'));
 for(const name of ['account','library'])await writeFile(join(src,name+'.html'),'<!doctype html><title>'+name+'</title>');
 context=await chromium.launchPersistentContext(join(root,'profile'),{
  channel:'chromium',headless:true,
  ...(process.env.WEBLIBRARY_CHROME?{executablePath:process.env.WEBLIBRARY_CHROME}:{}),
  ignoreDefaultArgs:['--disable-extensions'],
  args:['--disable-extensions-except='+extension,'--load-extension='+extension]
 });
 const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:15000});
 const origin='chrome-extension://'+new URL(worker.url()).host;
 const accountUrl=origin+'/src/account.html',libraryUrl=origin+'/src/library.html';
 await context.route('https://swordlab.dev/account/**',route=>route.fulfill({
  contentType:'text/html',
  body:`<!doctype html><button id="authorize">Authorize</button><script>
  document.querySelector('#authorize').onclick=()=>{
    const params=new URLSearchParams(location.search);
    const target=new URL(params.get('redirect_uri'));
    target.searchParams.set('code','c'.repeat(43));
    target.searchParams.set('state',params.get('state'));
    location.replace('#orna-callback='+encodeURIComponent(target.href));
  };
  </script>`
 }));
 const library=await context.newPage();await library.goto(libraryUrl);
 const account=await context.newPage();await account.goto(accountUrl);
 const source=await account.evaluate(()=>chrome.tabs.getCurrent());
 const login=()=>account.evaluate(()=>chrome.runtime.sendMessage({namespace:'swordlab-account',type:'login'}));
 const [hosted]=await Promise.all([context.waitForEvent('page'),login().then(result=>{
  assert.deepEqual(result,{ok:true,state:'authorizing'});return result;
 })]);await hosted.waitForURL('https://swordlab.dev/account/**');
 assert.equal(new URL(hosted.url()).searchParams.get('transport'),'tab');
 const windows=await account.evaluate(()=>chrome.windows.getAll({populate:true}));
 const hostTab=windows.flatMap(w=>w.tabs).find(t=>t.url?.startsWith('https://swordlab.dev/account/'));
 assert.equal(hostTab.windowId,source.windowId);
 assert.equal(await login().then(r=>r.state),'authorizing');
 assert.equal(context.pages().filter(p=>p.url().startsWith('https://swordlab.dev/account/')).length,1);
 const closed=Promise.all([account.waitForEvent('close'),hosted.waitForEvent('close')]);
 await hosted.locator('#authorize').click();
 await library.waitForURL(libraryUrl+'#signed-in',{timeout:15000});
 await closed;
 assert.deepEqual(await library.evaluate(()=>chrome.runtime.sendMessage({namespace:'swordlab-account',type:'status'})),{ok:true,state:'signed-in',user:{id:'fixture',name:'Reader',email:'reader@example.test'}});
 assert.equal(await library.evaluate(async()=>Boolean((await chrome.storage.session.get('swordlabAccountAuthorization')).swordlabAccountAuthorization)),false);
 console.log('PASS normal account tab in originating window; duplicate suppression, fragment callback and return to library');
 const logout=await library.evaluate(()=>chrome.runtime.sendMessage({namespace:'swordlab-account',type:'logout'}));
 assert.equal(logout.state,'signed-out');
 const trial=await context.newPage();await trial.goto(accountUrl+'#trial');
 const [trialHosted]=await Promise.all([context.waitForEvent('page'),trial.evaluate(()=>chrome.runtime.sendMessage({namespace:'swordlab-account',type:'login'})).then(result=>assert.equal(result.state,'authorizing'))]);await trialHosted.waitForURL('https://swordlab.dev/account/**');
 const trialClosed=trial.waitForEvent('close');
 await trialHosted.locator('#authorize').click();
 await trialHosted.waitForURL(accountUrl+'#trial',{timeout:15000});await trialClosed;
 assert.equal((await trialHosted.evaluate(()=>chrome.runtime.sendMessage({namespace:'swordlab-account',type:'status'}))).state,'signed-in');
 assert.equal(library.url(),libraryUrl+'#signed-in');
 console.log('PASS trial offer intent survives the real tab authorization callback without activation');

 const back=await context.newPage();await back.goto(origin+'/src/account-navigation.html');
 await back.locator('#account-profile').waitFor({state:'visible'});
 const original=await back.evaluate(()=>chrome.tabs.getCurrent());
 const beforeBack=context.pages().length;
 await back.locator('#account-back').click();
 await back.waitForURL(libraryUrl+'#records');
 assert.equal((await back.evaluate(()=>chrome.tabs.getCurrent())).id,original.id);
 assert.equal(context.pages().length,beforeBack);
 assert.equal(library.url(),libraryUrl+'#signed-in');
 console.log('PASS Account Back navigates the same tab without changing an existing library tab');

 const installUrl='https://swordlab.dev/products/orna/download/';
 await context.route(installUrl,route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Install</title>'}));
 for(const [type,destination] of [
  ['orna-crx-open-library',libraryUrl],
  ['orna-crx-open-update',libraryUrl+'#settings-update']
 ]){
  const install=await context.newPage();await install.goto(installUrl);
  const tabId=await worker.evaluate(async url=>(await chrome.tabs.query({url}))[0].id,installUrl);
  const count=context.pages().length;
  // A status probe makes messaging/distribution rejection explicit rather than
  // reporting it later as an ambiguous navigation timeout.
  const status=await install.evaluate(id=>new Promise((resolve,reject)=>{
   chrome.runtime.sendMessage(id,{type:'orna-crx-install-status'},reply=>{
    if(chrome.runtime.lastError)reject(Error(chrome.runtime.lastError.message));else resolve(reply);
   });
  }),new URL(origin).host);
  assert.equal(status?.ready,true,JSON.stringify(status));
  // A successful navigation destroys the sender document before it needs a reply.
  await install.evaluate(({id,type})=>{chrome.runtime.sendMessage(id,{type},()=>void chrome.runtime.lastError);},{id:new URL(origin).host,type});
  try{await install.waitForURL(destination,{timeout:15000});}
  catch(error){
   console.error('Install message diagnostics',await worker.evaluate(()=>globalThis.lastInstallMessage));
   throw error;
  }
  assert.equal((await install.evaluate(()=>chrome.tabs.getCurrent())).id,tabId);
  assert.equal(context.pages().length,count);
  assert.equal(library.url(),libraryUrl+'#signed-in');
  await install.close();
 }
 console.log('PASS official download-page actions navigate their original tab using real external messaging');

}finally{await context?.close();await rm(root,{recursive:true,force:true});}
