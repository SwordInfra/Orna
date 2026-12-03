import {chromium} from 'playwright';
import {spawn,execFileSync} from 'node:child_process';
import {openSync,closeSync} from 'node:fs';
import {readFile,writeFile,mkdir,readdir,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';
import {offerUpdate,assertOfferedVersion} from './r2-fixture.mjs';
import {readPolicyRows,policyConfirmed,refreshLivePolicy} from './policy-state.mjs';
import {closeExtensionViews,clickInstallLink,clickExtensionUpdateLink} from './views.mjs';
import {updatePackagePresent,activeVersionRecorded,activateStagedUpdate} from './update-state.mjs';
import {randomUUID} from 'node:crypto';
import {screenAction} from './profile-ui.mjs';
import * as windows from '../crx-windows/platform.mjs';
import {within,pollUntil} from './deadline.mjs';
import {setTimeout as sleep} from 'node:timers/promises';
const [kind,rootArg]=process.argv.slice(2),root=resolve(rootArg);
const meta=JSON.parse(await readFile(join(root,'metadata.json'),'utf8'));
const [initialVersion,nextVersion,directVersion]=meta.versions;
const sentinel=randomUUID();
let sentinelWritten=false,directDataWritten=false;
const app=kind==='edge'?'Microsoft Edge':'Google Chrome';
const win=process.platform==='win32';
const executable=win?windows.executable(kind):'/Applications/'+app+'.app/Contents/MacOS/'+app;
const scheme=kind==='edge'?'edge':'chrome';
const profileDir=join(root,'browser');
const evidence=join(root,'evidence');
await mkdir(evidence,{recursive:true});
let stage='preflight',browser,child,context;
let stageStarted=Date.now();
function enterStage(next){console.log('Stage:',stage,'elapsed ms:',Date.now()-stageStarted,'->',next);stage=next;stageStarted=Date.now();}
const result={browser:kind,platform:process.platform,stage,profileInstalled:false,policyConfirmed:false,installed:false,restartConfirmed:false,updated:false,fullPayload:meta.fullPayload,initialVersion,nextVersion,extensionId:meta.id,https:false,dataRetained:false,nativeHostFree:false,updateMode:'on-demand',periodicUpdateVerified:false,updateDownloaded:false,activationMode:null,idleActivationVerified:false,directVersion,directOverwriteVerified:false,directDataRetained:false,directRestartConfirmed:false};
const command=(bin,args,options={})=>execFileSync(bin,args,{encoding:'utf8',timeout:15000,...options}).trim();
const report=async()=>{result.stage=stage;await writeFile(join(evidence,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));};
const ui=(appName,mode)=>command('osascript',[resolve('test/crx-acceptance/ui.applescript'),appName,mode,meta.title]);
const profileReviewState={};
const screenUI=(appName,mode)=>screenAction({app:appName,mode,title:mode==='profile'?meta.profileTitle:meta.title,evidence,recognizer:join(root,'recognize'),state:mode==='profile'?profileReviewState:{expectedHost:new URL(meta.installUrl).host,expectedPath:new URL(meta.installUrl).pathname}});
const screenshot=async name=>{if(win)return;try{command('screencapture',['-x',join(evidence,name+'.png')]);}catch{}};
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
async function disconnect(){
 if(!browser)return;
 await bounded(()=>browser.close(),'disconnect browser',10000);
 browser=null;context=null;
 assert.equal(child.exitCode,null,'CDP disconnect unexpectedly closed browser');
 assert.equal(child.signalCode,null,'CDP disconnect unexpectedly signalled browser');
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
async function updateEvidence(){
 const entries=await readdir(join(profileDir,'Default','Extensions',meta.id)).catch(()=>[]);
 const state={directories:entries};
 for(const name of ['Preferences','Secure Preferences']){
  try{
   const prefs=JSON.parse(await readFile(join(profileDir,'Default',name),'utf8'));
   const extension=prefs.extensions?.settings?.[meta.id];
   if(extension)state[name]={manifestVersion:extension.manifest?.version,path:extension.path,state:extension.state,disableReasons:extension.disable_reasons,delayedInstallInfo:extension.delayed_install_info};
  }catch{}
 }
 return state;
}
async function checkVersion(version){
 // Do not steal focus from a native install confirmation by opening
 // an extension URL before the package is actually present.
 const entries=await readdir(join(profileDir,'Default','Extensions',meta.id)).catch(()=>[]);
 if(!entries.some(name=>name===version||name.startsWith(version+'_')))return false;
 const p=await bounded(()=>context.newPage(),'create browser page');
 try{
  await p.goto('chrome-extension://'+meta.id+'/status.html',{waitUntil:'domcontentloaded',timeout:5000});
  await p.locator('#version').waitFor({timeout:3000});
  const runtime=await bounded(()=>p.evaluate(async()=>{
   const manifest=chrome.runtime.getManifest();
   return {id:chrome.runtime.id,version:manifest.version,background:manifest.background?.service_worker,nativeMessaging:manifest.permissions?.includes('nativeMessaging')||false,sentinel:(await chrome.storage.local.get('ornaCrxAcceptanceSentinel')).ornaCrxAcceptanceSentinel};
  }),'read runtime version');
  if(runtime.version!==version||runtime.id!==meta.id||runtime.nativeMessaging)return false;
  if(meta.fullPayload&&runtime.background!=='src/background.js')return false;
  if(sentinelWritten&&runtime.sentinel!==sentinel)return false;
  return (await p.locator('#version').textContent())===version;
 }
 finally{await bounded(()=>p.close(),'close browser page',5000);}
}
// Verify a real record and cover via the product persistence modules, not
// only a generic chrome.storage sentinel. No account or real PDF is needed.
async function directData(write=false){
 const p=await page('chrome-extension://'+meta.id+'/status.html');
 try{
  return await p.evaluate(async({write,token})=>{
   const {createRecordStore}=await import(chrome.runtime.getURL('src/record-store.mjs'));
   const {putCover,getCoverBlob}=await import(chrome.runtime.getURL('src/cover-cache.mjs'));
   const store=createRecordStore(chrome.storage.local),id='crx-direct-'+token;
   const expected={id,kind:'pdf',type:'local',tracked:true,title:'CRX retention PDF',url:'file:///orna-ci-test.pdf',progress:{version:2,page:37},openCount:4,readSeconds:120};
   if(write){await store.replace([expected]);await putCover(id,new Blob([token],{type:'image/jpeg'}));}
   const record=await store.get(id),cover=await getCoverBlob(id);
   return !!record&&record.id===id&&record.url===expected.url&&record.title===expected.title&&record.progress?.page===37&&record.openCount===4&&record.readSeconds===120&&cover?.type==='image/jpeg'&&await cover.text()===token;
  },{write,token:sentinel});
 }finally{await bounded(()=>p.close(),'close browser page',5000);}
}
try{
 assert.ok(win||process.platform==='darwin','native acceptance requires Windows or macOS');
 assert.equal(process.env.GITHUB_ACTIONS,'true','disposable hosted runner only');
 if(!win){
 const enrollment=command('profiles',['status','-type','enrollment']);
 await writeFile(join(evidence,'enrollment.txt'),enrollment);
 assert.match(enrollment,/MDM enrollment:\s*No/i);
 assert.match(enrollment,/Enrolled via DEP:\s*No/i);
 let domain='';
 try{domain=command('dsconfigad',['-show']);}catch{}
 assert.ok(!/Active Directory Domain\s*=/i.test(domain),'AD-joined runner is not a valid personal Mac');
 }
 enterStage('pre-authorization-browser');
 await launch();
 const originalPid=child.pid;
 const policy=await page(scheme+'://policy/');
 const reloadPolicy=policy.getByRole('button',{name:/reload policies/i});
 await reloadPolicy.waitFor({state:'visible',timeout:15000});
 const beforePolicy=await bounded(()=>policy.evaluate(readPolicyRows),'read initial policies');
 assert.equal(policyConfirmed(beforePolicy,meta),false,'test policy must not be active before authorization');
 await writeFile(join(evidence,'policy-before-authorization.json'),JSON.stringify(beforePolicy,null,2));
 result.browserStartedBeforeAuthorization=true;
 if(!win){
 enterStage('ordinary-profile');
 command('open',[join(root,'test.mobileconfig')]);
 await sleep(2500);
 command('open',['x-apple.systempreferences:com.apple.Profiles-Settings.extension']);
 await until(async()=>{
  const profiles=command('profiles',['list','-type','configuration']);
  if(profiles.includes(meta.profile)){await writeFile(join(evidence,'profiles.txt'),profiles);return true;}
  try{console.log('profile UI:',screenUI('System Settings','profile'));}catch(e){console.log('profile UI unavailable:',e.message);}
  return false;
 },65000,'ordinary .mobileconfig was not installed through normal System Settings consent');
 result.profileInstalled=true;
 const afterEnrollment=command('profiles',['status','-type','enrollment']);
 await writeFile(join(evidence,'enrollment-after.txt'),afterEnrollment);
 assert.match(afterEnrollment,/MDM enrollment:\s*No/i);
 assert.match(afterEnrollment,/Enrolled via DEP:\s*No/i);
 await screenshot('installed-profile');
 }
 enterStage('policy');
 const readPolicy=async()=>{
  const rows=await policy.evaluate(readPolicyRows);
  await writeFile(join(evidence,'policy-values.json'),JSON.stringify(rows,null,2));
  await snapshot(policy,'policy');
  if(!policyConfirmed(rows,meta)){
   const shape=await policy.evaluate(()=>{
    const matches=[];
    function inspect(root){
     for(const el of root.querySelectorAll('*')){
      const t=el.textContent.trim();
      if((t==='ExtensionInstallSources'||t==='ExtensionInstallAllowlist')&&el.children.length===0){
       const ancestors=[];let n=el;
       for(let i=0;n&&i<5;i++,n=n.parentElement||n.getRootNode().host){
        ancestors.push({tag:n.tagName,className:typeof n.className==='string'?n.className:'',id:n.id,html:n.outerHTML.slice(0,18000)});
       }
       matches.push(ancestors);
      }
      if(el.shadowRoot)inspect(el.shadowRoot);
     }
    }
    inspect(document);
    return matches;
   });
   await writeFile(join(evidence,'policy-dom.json'),JSON.stringify(shape,null,2));
  }
  return rows;
 };
 if(win){
  enterStage('automatic-windows-policy');
  let before=true;
  await windows.verifyAutomaticPolicyRefresh({
   meta,processId:()=>child?.exitCode===null&&child?.signalCode===null?child.pid:null,
   read:async()=>{
    const rows=await readPolicy();
    if(before){await writeFile(join(evidence,'policy-before.json'),JSON.stringify(rows,null,2));before=false;}
    return rows;
   },
   apply:async()=>{await windows.applyPolicy(meta,evidence);result.windowsPolicyConfigured=true;},
   refresh:async()=>{result.gpupdate=await windows.refreshPolicy(evidence);},
   wait:until
  });
  result.automaticPolicyRefreshConfirmed=true;
 }else{
  await policy.bringToFront();
  const beforeRefresh=await bounded(()=>policy.evaluate(readPolicyRows),'read policies before refresh');
  await writeFile(join(evidence,'policy-before-refresh.json'),JSON.stringify(beforeRefresh,null,2));
  result.policyAlreadyActiveBeforeRefresh=policyConfirmed(beforeRefresh,meta);
  await refreshLivePolicy({
   processId:()=>child?.exitCode===null&&child?.signalCode===null?child.pid:null,
   reload:()=>reloadPolicy.click(),wait:until,meta,read:readPolicy
  });
 }
 assert.equal(child.pid,originalPid);
 result.livePolicyRefreshConfirmed=true;
 result.policyConfirmed=true;
 enterStage('website-install');
 const install=await context.newPage();
 const response=await install.goto(meta.installUrl,{waitUntil:'domcontentloaded'});
 assert.ok(response?.ok(),'install page unavailable');
 assert.equal(response.url(),meta.installUrl);
 if(meta.fullPayload){
  assert.equal(new URL(response.url()).protocol,'https:');
  const tls=await response.securityDetails();
  assert.ok(tls?.issuer,'missing trusted HTTPS connection details');
  await writeFile(join(evidence,'tls.json'),JSON.stringify(tls,null,2));
  result.https=true;
  result.r2SignedTransport=true;
 }
 await install.bringToFront();
 // Native mouse action on the visible hyperlink, without CDP download handling.
 await clickInstallLink(install,meta.installUrl);
 await screenshot('after-install-click');
 await until(async()=>{
  try{if(await checkVersion(initialVersion))return true;}catch{}
  try{console.log('browser UI:',win?windows.consent(child.pid,meta.title,evidence):screenUI(app,'browser'));}catch(e){console.log('browser UI unavailable:',e.message);}
  return false;
 },60000,'ordinary link did not install the CRX via native browser confirmation');
 assert.equal(child.pid,originalPid,'first install must use original browser process');
 result.firstInstallWithoutRestart=true;
 result.installed=true;
 result.nativeHostFree=true;
 const seed=await page('chrome-extension://'+meta.id+'/status.html');
 try{
  await bounded(()=>seed.evaluate(async token=>chrome.storage.local.set({ornaCrxAcceptanceSentinel:token}),sentinel),'seed local storage');
  sentinelWritten=true;
 }finally{await bounded(()=>seed.close(),'close seed page',5000);}
 assert.ok(await checkVersion(initialVersion),'initial storage sentinel mismatch');
 await screenshot('browser-install');
 enterStage('restart');
 await stop();await launch();
 await until(()=>checkVersion(initialVersion),25000,'extension did not remain enabled after restart');
 result.restartConfirmed=true;
 await bounded(()=>closeExtensionViews(context,meta.id),'close extension views');
 enterStage('native-update');
 await offerUpdate(root,nextVersion);
 const status=await page('chrome-extension://'+meta.id+'/status.html');
 try{
  await status.locator('#check').click();
  // Observe the real native update result, then release the extension page.
  // Open extension pages prevent Chromium from applying pending updates.
  const response=await until(async()=>await status.locator('#result').textContent({timeout:2000}),30000,'native update check callback missing');
  await writeFile(join(evidence,'update-check.json'),response);
  console.log('Native update check:',response);
  result.updateCheck=JSON.parse(response);
 }finally{
  await bounded(()=>status.close(),'close status page',5000);
 }
 await bounded(()=>closeExtensionViews(context,meta.id),'close extension views');
 await writeFile(join(evidence,'update-before-idle.json'),JSON.stringify(await updateEvidence(),null,2));
 // Verify the browser actually staged the signed package before testing activation.
 const staged=await until(async()=>{
  const state=await updateEvidence();
  return updatePackagePresent(state,nextVersion)&&state;
 },45000,'native update package was not staged');
 result.updateDownloaded=true;
 await writeFile(join(evidence,'update-staged.json'),JSON.stringify(staged,null,2));
 // Playwright attaches extension service-worker targets. Remove that possible
 // source of keepalive while allowing the normal browser process to run.
 await disconnect();
 const deadline=Date.now()+90000;
 let activated=false;
 do{
  const state=await updateEvidence();
  await writeFile(join(evidence,'update-state.json'),JSON.stringify(state,null,2));
  if(activeVersionRecorded(state,nextVersion)){activated=true;break;}
  await sleep(1500);
 }while(Date.now()<deadline);
 if(activated){
  await connect();
  await until(()=>checkVersion(nextVersion),25000,'active update failed runtime verification');
  result.idleActivationVerified=true;
  result.activationMode='idle';
  result.updated=true;
  enterStage('updated-restart');
  await stop();await launch();
 }else{
  // Chromium may defer a staged update while a background worker is active.
  // Record the distinction, then verify its documented normal-restart path.
  result.activationMode='browser-restart';
  enterStage('updated-restart');
  await stop();await launch();
 }
 await until(()=>checkVersion(nextVersion),45000,'staged native update did not activate after normal browser restart');
 result.updated=true;
 result.updatedRestartConfirmed=true;
 result.dataRetained=true;
 // A third signed version is intentionally NOT advertised by update.xml.
 // The only upgrade path to it is the normal HTTPS CRX link in the installed
 // extension itself. The existing authorized website fixture remains unchanged.
 enterStage('direct-overwrite');
 assert.ok(await checkVersion(nextVersion));
 if(meta.fullPayload){
  assert.ok(await bounded(()=>directData(true),'seed records and cover'),'could not seed record and IndexedDB cover');
  directDataWritten=true;
 }
 // Observe actual browser throttling if it occurs. The direct test must not
 // rely on requestUpdateCheck to stage the third version.
 const checks=[];
 const checkPage=await page('chrome-extension://'+meta.id+'/status.html');
 try{
  for(let attempt=0;attempt<2;attempt++){
   await checkPage.locator('#result').evaluate(el=>el.textContent='');
   await checkPage.locator('#check').click();
   const response=await until(async()=>await checkPage.locator('#result').textContent({timeout:1000}),12000,'check callback missing').catch(()=>null);
   if(!response){checks.push({status:'callback-timeout'});break;}
   const observed=JSON.parse(response);checks.push(observed);
   if(observed.status==='throttled'||observed.status?.status==='throttled')break;
  }
 }finally{await bounded(()=>checkPage.close(),'close preflight page',5000);}
 result.directPreflightChecks=checks;
 result.directThrottleObserved=checks.some(x=>x.status==='throttled'||x.status?.status==='throttled');
 await writeFile(join(evidence,'direct-preflight-checks.json'),JSON.stringify(checks,null,2));
 await bounded(()=>closeExtensionViews(context,meta.id),'close extension views');
 await assertOfferedVersion(root,nextVersion);
 assert.ok(!updatePackagePresent(await updateEvidence(),directVersion),'direct package already staged');
 const overwrite=await page('chrome-extension://'+meta.id+'/status.html');
 await bounded(()=>overwrite.evaluate(()=>chrome.storage.session.remove('ornaCiObservedUpdate')),'clear observed update');
 result.directSource='extension-page';
 const overwritePid=child.pid;
 await overwrite.bringToFront();
 await clickExtensionUpdateLink(overwrite,meta.id,meta.url+'Orna-'+directVersion+'.crx');
 await screenshot('direct-overwrite-click');
 enterStage('direct-overwrite-stage-package');
 const directStaged=await until(async()=>{
  const state=await updateEvidence();
  if(updatePackagePresent(state,directVersion))return state;
  try{console.log('direct overwrite UI:',win?windows.consent(child.pid,meta.title,evidence):screenUI(app,'browser-update'));}catch(e){console.log('browser UI unavailable:',e.message);}
  return false;
 },60000,'signed direct CRX from extension page was not staged under existing source policy');
 result.directPackageStaged=true;
 await writeFile(join(evidence,'direct-staged.json'),JSON.stringify(directStaged,null,2));
 if(!overwrite.isClosed())try{result.directUpdateEvent=await bounded(()=>overwrite.evaluate(async()=>{const {ornaCiObservedUpdate}=await chrome.storage.session.get('ornaCiObservedUpdate');return ornaCiObservedUpdate??null;}),'read direct update event',5000);}catch(e){result.directUpdateEventError=e.message;}
 await assertOfferedVersion(root,nextVersion);
 assert.equal(child.pid,overwritePid);
 // Avoid keeping the old extension alive through inspection or CDP. If
 // idle activation does not occur, explicitly request runtime.reload()
 // from the installed extension, never restart the browser to claim success.
 enterStage('direct-overwrite-activate');
 await bounded(()=>closeExtensionViews(context,meta.id),'close extension views');
 await disconnect();
 const idleEnd=Date.now()+20000;
 while(Date.now()<idleEnd&&!activeVersionRecorded(await updateEvidence(),directVersion))await sleep(1000);
 await connect();
 try{
  result.directActivationMode=await activateStagedUpdate({
   version:directVersion,processId:()=>child?.exitCode===null&&child?.signalCode===null?child.pid:null,
   read:updateEvidence,check:version=>bounded(()=>checkVersion(version),'verify running version',15000),
   reload:async()=>{
    await writeFile(join(evidence,'direct-before-reload.json'),JSON.stringify(await updateEvidence(),null,2));
    const p=await page('chrome-extension://'+meta.id+'/status.html');
    try{
     const running=await bounded(()=>p.evaluate(()=>chrome.runtime.getManifest().version),'read pre-reload version');
     if(running===directVersion)return false;
     assert.equal(running,nextVersion,'reload must target old running version');
     result.directReloadAttempted=true;
     // The extension context may disappear before the evaluation returns.
     try{await bounded(()=>p.evaluate(()=>{chrome.runtime.reload();}),'runtime.reload',5000);}
     catch(e){console.log('Reload call ended:',e.message);}
    }finally{if(!p.isClosed())await bounded(()=>p.close(),'close reload page',5000);}
   },
   wait:until
  });
 }catch(error){
  result.directActivationMode='not-activated-in-session';
  await writeFile(join(evidence,'direct-before-diagnostic-restart.json'),JSON.stringify(await updateEvidence(),null,2));
  // Diagnostic only. A restart-only result must still fail the no-restart gate.
  try{
   await stop();await launch();
   await until(()=>checkVersion(directVersion),45000,'direct CRX did not activate after diagnostic restart');
   result.directRestartConfirmed=true;
   result.directRestartDataRetained=directDataWritten?await bounded(()=>directData(),'read records after diagnostic restart'):true;
  }catch(e){result.directDiagnosticRestartError=e.message;}
  throw error;
 }
 assert.equal(child.pid,overwritePid,'direct update changed browser process');
 await assertOfferedVersion(root,nextVersion);
 result.directOverwriteVerified=true;
 if(directDataWritten)assert.ok(await bounded(()=>directData(),'verify records and cover'),'record or IndexedDB cover lost on direct overwrite');
 result.directDataRetained=true;
 await writeFile(join(evidence,'direct-overwrite-state.json'),JSON.stringify(await updateEvidence(),null,2));
 await screenshot('direct-overwrite-confirmed');
 enterStage('direct-overwrite-restart');
 await stop();await launch();
 await until(()=>checkVersion(directVersion),45000,'direct overwrite did not survive restart');
 if(directDataWritten)assert.ok(await bounded(()=>directData(),'verify records and cover'),'record or IndexedDB cover lost after restart');
 result.directRestartConfirmed=true;
 enterStage('passed');
}catch(error){
 result.error=error.message;
 console.error('Stage failed:',stage,error);
 await screenshot('failure');
 if(context&&(['native-update','updated-restart'].includes(stage)||stage.startsWith('direct-overwrite'))){
  try{await writeFile(join(evidence,'update-failure-state.json'),JSON.stringify(await updateEvidence(),null,2));}catch{}
  try{const p=await page(scheme+'://extensions/');await sleep(1000);await snapshot(p,'extensions');}catch(e){console.error('extensions',e.message);}
 }
 if(context&&(stage==='website-install'||stage.startsWith('direct-overwrite'))){
  // Read browser-owned downloads and extensions UI for a concrete rejection
  // reason after saving the original native confirmation screenshot.
  for(const name of ['downloads','extensions']){
   try{const p=await page(scheme+'://'+name+'/');await sleep(1000);await snapshot(p,name);}catch(e){console.error(name,e.message);}
  }
 }
 if(!win)for(const a of ['System Settings',app]){
  try{await writeFile(join(evidence,a.replaceAll(' ','-')+'-ui.txt'),ui(a,'inspect'));}catch(e){console.error('UI inspection:',e.message);}
 }
 process.exitCode=1;
}finally{
 // Close only the disposable process this harness started; never wait for
 // a modal-blocked Browser.close forever or silently accept forced cleanup.
 const spawned=child;
 try{await bounded(stop,'final browser cleanup',30000);}
 catch(e){
  result.browserCleanupError=e.message;
  console.error('cleanup browser:',e.message);
  if(spawned?.exitCode===null&&spawned?.signalCode===null){
   spawned.kill('SIGKILL');
   try{await until(()=>spawned.exitCode!==null||spawned.signalCode!==null,5000,'force stop test browser');}catch(error){console.error(error.message);}
  }
  if(stage==='passed')enterStage('cleanup');
  process.exitCode=1;
 }
 try{const log=join(evidence,'browser.log');const raw=await readFile(log,'utf8');await writeFile(log,raw.replace(/(https:\/\/[^\s"'<>]+\.r2\.cloudflarestorage\.com\/[^\s"'<>?]+)\?[^\s"'<>]+/g,'$1?[redacted]'));}catch{}
 // Remove only the test profile, if it was actually installed.
 if(win){
  try{windows.removePolicy(evidence);result.windowsPolicyCleaned=true;}
  catch(e){result.windowsPolicyCleaned=false;result.cleanupError=e.message;if(stage==='passed')stage='cleanup';console.error('Windows test policy cleanup:',e.message);process.exitCode=1;}
 }
 if(!win&&result.profileInstalled)try{command('profiles',['remove','-identifier',meta.profile]);}catch(e){result.profileCleanupError=e.message;console.error('test profile removal:',e.message);if(stage==='passed')enterStage('cleanup');process.exitCode=1;}
 await report();
 // A detached Playwright transport may still own an event-loop handle.
 // All evidence is persisted; exit explicitly so R2 cleanup can run.
 await bounded(()=>new Promise(resolve=>process.stdout.write('',resolve)),'flush report',2000).catch(()=>{});
 process.exit(process.exitCode??0);
}
