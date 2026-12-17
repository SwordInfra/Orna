// Real extension APIs; only the SwordLab website and token server are mocked.
import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {mkdtemp,cp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const root=await mkdtemp(join(tmpdir(),'orna-account-tab-'));
const extension=join(root,'extension'),src=join(extension,'src');
let context;
try{
 // Copy the production module tree, not a hand-maintained import allowlist.
 // The isolated worker below mocks only the account server.
 await cp(new URL('../src/',import.meta.url),src,{recursive:true});
 await writeFile(join(extension,'manifest.json'),JSON.stringify({manifest_version:3,name:'Orna account tab fixture',version:'1.0.0',permissions:['tabs','storage','identity'],background:{service_worker:'src/background.js',type:'module'}}));
 await writeFile(join(src,'background.js'),`import {installAccountBackground} from './account-background.mjs';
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

}finally{await context?.close();await rm(root,{recursive:true,force:true});}
