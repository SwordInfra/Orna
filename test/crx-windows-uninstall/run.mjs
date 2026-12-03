// Standalone Windows removal qualification. Install once solely as setup.
import {chromium} from 'playwright';
import {spawn} from 'node:child_process';
import {openSync,closeSync} from 'node:fs';
import {readFile,writeFile,mkdir,readdir,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';
import {fixtureSpec} from '../crx-acceptance/r2-fixture.mjs';
import {readPolicyRows,policyConfirmed} from '../crx-acceptance/policy-state.mjs';
import {clickInstallLink,closeExtensionViews} from '../crx-acceptance/views.mjs';
import {within,pollUntil} from '../crx-acceptance/deadline.mjs';
import * as windows from './platform.mjs';
import {readUninstalledState,uninstalledStateConfirmed,extensionListStatus,observeFreshExtensionList} from './uninstalled-state.mjs';
assert.equal(process.platform,'win32','Windows only');
assert.equal(process.env.GITHUB_ACTIONS,'true','disposable hosted runner only');
assert.equal(process.env.RUNNER_OS,'Windows','Windows runner required');
const root=resolve(process.argv[2]);
const meta=fixtureSpec(JSON.parse(await readFile(join(root,'metadata.json'),'utf8')));
assert.equal(meta.browser,'edge');
assert.equal(meta.fullPayload,true);
const initialVersion=meta.versions[0],scheme='edge',executable=windows.executable('edge');
const profileDir=join(root,'browser'),evidence=join(root,'evidence');
await mkdir(evidence,{recursive:true});
let stage='preflight',browser,child,context;
const result={browser:'edge',platform:process.platform,mode:'uninstall-only',initialVersion,extensionId:meta.id,installed:false,uninstallConfirmed:false,authorizationRevoked:false,unrelatedPolicyRetained:false,uninstallRestartConfirmed:false};
function enterStage(next){console.log('Stage:',stage,'->',next);stage=next;}
const until=pollUntil;
const bounded=(fn,label,ms=15000)=>within(fn,ms,label);
async function launch(){
 await mkdir(profileDir,{recursive:true});
 await rm(join(profileDir,'DevToolsActivePort'),{force:true});
 const browserLog=openSync(join(evidence,'browser.log'),'a');
 try{
  const {ORNA_CRX_CI_R2_WRITE_TOKEN,...browserEnv}=process.env;
  child=spawn(executable,['--user-data-dir='+profileDir,'--remote-debugging-port=0','--no-first-run','--no-default-browser-check','--enable-logging=stderr','--vmodule=extension_updater=2,extension_downloader=2,crx_installer=2,extension_service=2,update_install_gate=2','about:blank'],{stdio:['ignore',browserLog,browserLog],env:browserEnv});
 }finally{closeSync(browserLog);}
 await connect();
}
async function connect(){
 const port=await until(async()=>{
  const content=await readFile(join(profileDir,'DevToolsActivePort'),'utf8');
  const port=Number(content.split('\n')[0]);
  const response=await fetch('http://127.0.0.1:'+port+'/json/version',{signal:AbortSignal.timeout(1000)});
  return response.ok&&port;
 },30000,'browser CDP not ready');
 // Playwright ordinarily sets Browser.setDownloadBehavior=allowAndName.
 // CRX downloads must instead use the real browser's normal install path.
 browser=await bounded(()=>chromium.connectOverCDP('http://127.0.0.1:'+port,{noDefaults:true,timeout:12000}),'connect browser');
 result.browserVersion=browser.version();
 context=browser.contexts()[0];
 context.setDefaultTimeout(10000);
 context.setDefaultNavigationTimeout(10000);
}
async function stop(){
 if(!child)return;
 if(child.exitCode===null&&child.signalCode===null){
  if(!browser)await connect();
  // Normal browser shutdown, not an extension reload or a file replacement.
  const session=await bounded(()=>browser.newBrowserCDPSession(),'open shutdown CDP',5000);
  await bounded(()=>session.send('Browser.close'),'normal browser close',10000).catch(error=>console.log('Browser.close ended:',error.message));
  await until(()=>child.exitCode!==null||child.signalCode!==null,15000,'browser did not exit normally');
 }
 if(browser)await bounded(()=>browser.close(),'release CDP connection',5000);
 child=null;browser=null;context=null;
}
async function page(url){const p=await bounded(()=>context.newPage(),'create browser page');await bounded(()=>p.goto(url,{waitUntil:'domcontentloaded',timeout:10000}),'navigate browser page');return p;}
async function snapshot(p,name){
 const content=await bounded(()=>p.evaluate(()=>{
  function text(node){return Array.from(node.childNodes||[]).map(x=>x.nodeType===3?x.textContent:(x.shadowRoot?text(x.shadowRoot):text(x))).join(' ')}
  return text(document.body).replace(/\s+/g,' ');
 }),'inspect page');
 await writeFile(join(evidence,name+'.txt'),content);
 await bounded(()=>p.screenshot({path:join(evidence,name+'.png'),timeout:5000}),'page screenshot',6000).catch(()=>{});
 return content;
}
async function installedRuntime(){
 const entries=await readdir(join(profileDir,'Default','Extensions',meta.id)).catch(e=>{if(e.code==='ENOENT')return [];throw e;});
 if(!entries.some(n=>n===initialVersion||n.startsWith(initialVersion+'_')))return false;
 const p=await bounded(()=>context.newPage(),'create runtime verification page');
 try{
  await p.goto('chrome-extension://'+meta.id+'/status.html',{waitUntil:'domcontentloaded',timeout:5000});
  await p.locator('#version').waitFor({timeout:3000});
  const runtime=await p.evaluate(()=>({id:chrome.runtime.id,version:chrome.runtime.getManifest().version,background:chrome.runtime.getManifest().background?.service_worker}));
  return runtime.id===meta.id&&runtime.version===initialVersion&&runtime.background==='src/background.js';
 }finally{await bounded(()=>p.close(),'close runtime verification page',5000);}
}
try{
 enterStage('fixture-authorization');
 await windows.applyPolicy(meta,evidence);
 await launch();
 const policy=await page(scheme+'://policy/');
 try{
  await policy.getByRole('button',{name:/reload policies/i}).waitFor({state:'visible',timeout:15000});
  await until(async()=>{
   const rows=await policy.evaluate(readPolicyRows);
   await writeFile(join(evidence,'policy-values.json'),JSON.stringify(rows,null,2));
   return policyConfirmed(rows,meta);
  },45000,'fixture authorization not active');
 }finally{await policy.close();}
 result.policyConfirmed=true;
 enterStage('fixture-install');
 const install=await context.newPage();
 const response=await install.goto(meta.installUrl,{waitUntil:'domcontentloaded'});
 assert.ok(response?.ok(),'fixture install page unavailable');
 assert.equal(response.url(),meta.installUrl);
 assert.equal(new URL(response.url()).protocol,'https:');
 assert.ok((await response.securityDetails())?.issuer,'missing trusted HTTPS connection details');
 await install.bringToFront();
 await clickInstallLink(install,meta.installUrl);
 await until(async()=>{
  try{if(await installedRuntime())return true;}catch{}
  try{console.log('browser UI:',windows.consent(child.pid,meta.title,evidence));}catch(e){console.log('browser UI unavailable:',e.message);}
  return false;
 },60000,'normal signed fixture installation did not complete');
 result.installed=true;
 await install.close();
 await bounded(()=>closeExtensionViews(context,meta.id),'close fixture extension views');
 enterStage('windows-uninstall');
 const installedList=await page(scheme+'://extensions/');
 await until(async()=>{
  const aria=await installedList.locator('body').ariaSnapshot({timeout:5000});
  await writeFile(join(evidence,'windows-installed-list-aria.txt'),aria);
  const status=extensionListStatus(aria,meta.title);
  return status.ready&&status.present;
 },30000,'installed extension missing from hydrated extension list');
 await installedList.close();
 const details=await page(windows.extensionDetailsUrl(meta.id));
 await details.bringToFront();
 await details.getByText(meta.title,{exact:true}).first().waitFor({state:'visible',timeout:15000});
 await snapshot(details,'windows-before-uninstall');
 await writeFile(join(evidence,'windows-uninstall-aria.txt'),await details.locator('body').ariaSnapshot({timeout:5000}));
 await writeFile(join(evidence,'windows-uninstall-controls.json'),JSON.stringify(await details.evaluate(()=>{
  const output=[];
  function visit(root){
   for(const el of root.querySelectorAll('*')){
    if(el.shadowRoot)visit(el.shadowRoot);
    if(el.matches('button,a,[role=button],[role=link]')){
     const text=(el.innerText||el.textContent||'').trim();
     output.push({tag:el.tagName,role:el.getAttribute('role'),text,ariaLabel:el.getAttribute('aria-label'),title:el.getAttribute('title')});
    }
   }
  }
  visit(document);return output;
 }),null,2));

 let confirm,restartedList;
 await windows.verifyNativeRemoval({
  installed:async()=>{
   if(details.url()===windows.extensionDetailsUrl(meta.id))return await details.getByText(meta.title,{exact:true}).first().isVisible();
   assert.equal(details.url(),scheme+'://extensions/','unexpected extension removal page');
   return observeFreshExtensionList({
    title:meta.title,
    open:()=>page(scheme+'://extensions/'),
    read:p=>p.locator('body').ariaSnapshot({timeout:5000}),
    close:p=>p.close(),
    record:async(aria,status)=>{
     await writeFile(join(evidence,'windows-uninstall-fresh-list-aria.txt'),aria);
     await writeFile(join(evidence,'windows-uninstall-fresh-list-status.json'),JSON.stringify(status,null,2));
     const state=await readUninstalledState(profileDir,meta.id);
     await writeFile(join(evidence,'windows-uninstall-pre-revoke-state.json'),JSON.stringify(state,null,2));
    }
   });
  },
  clickRemove:async()=>{confirm=await windows.removeFromEdge({
   details,meta,nativeConsent:()=>windows.uninstallConsent(child.pid,meta.title,evidence),
   record:async(name,p)=>{
    const aria=await p.locator('body').ariaSnapshot({timeout:5000}).catch(()=>null);
    if(aria!==null)await writeFile(join(evidence,'windows-uninstall-'+name+'-aria.txt'),aria);
    await p.screenshot({path:join(evidence,'windows-uninstall-'+name+'.png'),timeout:5000}).catch(()=>{});
   }
  });},
  confirmRemove:()=>confirm(),
  wait:until,
  seedUnrelated:()=>windows.unrelatedPolicy('seed',evidence),
  revoke:()=>windows.removePolicy(evidence),
  checkRegistry:()=>windows.unrelatedPolicy('check',evidence),
  restart:async()=>{await snapshot(details,'windows-after-uninstall');await stop();await launch();restartedList=await page(scheme+'://extensions/');},
  policyAbsent:async()=>{
   const p=await page(scheme+'://policy/');
   try{
    await p.getByRole('button',{name:/reload policies/i}).waitFor({state:'visible',timeout:15000});
    const rows=await p.evaluate(readPolicyRows);
    await writeFile(join(evidence,'policy-after-revoke.json'),JSON.stringify(rows,null,2));
    return rows.length===0;
   }finally{await p.close();}
  },
  verifyGone:async()=>{
   const state=await readUninstalledState(profileDir,meta.id);
   const aria=await restartedList.locator('body').ariaSnapshot({timeout:5000});
   const extensionList=extensionListStatus(aria,meta.title);
   await writeFile(join(evidence,'windows-restarted-list-aria.txt'),aria);
   await writeFile(join(evidence,'uninstalled-state.json'),JSON.stringify({...state,extensionList},null,2));
   return extensionList.ready&&!extensionList.present&&uninstalledStateConfirmed(state);
  }
 });
 await snapshot(restartedList,'windows-restarted-list');
 await restartedList.close();
 result.uninstallConfirmed=true;
 result.authorizationRevoked=true;
 result.unrelatedPolicyRetained=true;
 result.uninstallRestartConfirmed=true;
 enterStage('passed');
}catch(e){
 result.error=e.message;
 console.error('Stage failed:',stage,e);
 if(context)try{
  const p=context.pages().find(p=>p.url().startsWith('edge://extensions/'));
  if(p)await snapshot(p,'windows-uninstall-failure');
 }catch{}
 process.exitCode=1;
}finally{
 const spawned=child;
 try{await bounded(stop,'final browser cleanup',30000);result.browserCleaned=true;}
 catch(e){
  result.browserCleanupError=e.message;
  if(spawned?.exitCode===null&&spawned?.signalCode===null){
   spawned.kill('SIGKILL');
   await until(()=>spawned.exitCode!==null||spawned.signalCode!==null,5000,'force stop test browser').catch(()=>{});
  }
  if(stage==='passed')enterStage('cleanup');process.exitCode=1;
 }
 try{windows.unrelatedPolicy('cleanup',evidence);result.unrelatedPolicyCleaned=true;}
 catch(e){result.unrelatedPolicyCleanupError=e.message;if(stage==='passed')enterStage('cleanup');process.exitCode=1;}
 try{windows.removePolicy(evidence);result.windowsPolicyCleaned=true;}
 catch(e){result.cleanupError=e.message;if(stage==='passed')enterStage('cleanup');process.exitCode=1;}
 try{
  const log=join(evidence,'browser.log');
  const raw=await readFile(log,'utf8');
  await writeFile(log,raw.replace(/(https:\/\/[^\s"'<>]+\.r2\.cloudflarestorage\.com\/[^\s"'<>?]+)\?[^\s"'<>]+/g,'$1?[redacted]'));
 }catch{}
 result.stage=stage;
 await writeFile(join(evidence,'result.json'),JSON.stringify(result,null,2));
 console.log(JSON.stringify(result));
 await bounded(()=>new Promise(resolve=>process.stdout.write('',resolve)),'flush report',2000).catch(()=>{});
 process.exit(process.exitCode??0);
}
