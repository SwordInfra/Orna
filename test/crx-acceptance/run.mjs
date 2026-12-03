import {chromium} from 'playwright';
import {spawn,execFileSync} from 'node:child_process';
import {openSync,closeSync} from 'node:fs';
import {readFile,writeFile,mkdir,readdir,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';
import {offerUpdate} from './r2-fixture.mjs';
import {readPolicyRows,policyConfirmed,refreshLivePolicy} from './policy-state.mjs';
import {closeExtensionViews,clickInstallLink} from './views.mjs';
import {updatePackagePresent} from './update-state.mjs';
import {randomUUID} from 'node:crypto';
import {screenAction} from './profile-ui.mjs';
import * as windows from '../crx-windows/platform.mjs';
import {readUninstalledState,uninstalledStateConfirmed,extensionListStatus,observeFreshExtensionList} from '../crx-windows/uninstalled-state.mjs';
import {within,pollUntil} from './deadline.mjs';
import {verifyNativeSeries} from './native-series.mjs';
import {setTimeout as sleep} from 'node:timers/promises';
const [kind,rootArg]=process.argv.slice(2),root=resolve(rootArg);
const meta=JSON.parse(await readFile(join(root,'metadata.json'),'utf8'));
const [initialVersion,nextVersion]=meta.versions;
const sentinel=randomUUID();
let sentinelWritten=false;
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
const result={browser:kind,platform:process.platform,stage,profileInstalled:false,policyConfirmed:false,installed:false,restartConfirmed:false,updated:false,fullPayload:meta.fullPayload,initialVersion,nextVersion,extensionId:meta.id,https:false,dataRetained:false,nativeHostFree:false,updateMode:'on-demand',periodicUpdateVerified:false,updateDownloaded:false,activationMode:null,idleActivationVerified:false,continuousUpgradeVerified:false,continuousUpgrades:[],continuousRestartConfirmed:false};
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
async function readingData(write=false){
 const p=await page('chrome-extension://'+meta.id+'/status.html');
 try{
  return await bounded(()=>p.evaluate(async({write,token})=>{
   const {createRecordStore}=await import(chrome.runtime.getURL('src/record-store.mjs'));
   const {openAccountLibrary}=await import(chrome.runtime.getURL('src/account-library-storage.mjs'));
   const {createScopedCoverCache}=await import(chrome.runtime.getURL('src/scoped-cover-cache.mjs'));
   const lease=await openAccountLibrary(chrome.storage.local);
   if(lease.owner!=='guest')throw Error('Disposable CRX profile must use the guest library');
   const {putCover,getCoverBlob}=createScopedCoverCache(lease);
   const store=createRecordStore(lease),id='crx-series-'+token;
   const expected={id,kind:'pdf',type:'local',tracked:true,title:'CRX retention PDF',url:'file:///orna-ci-test.pdf',progress:{version:2,page:37},openCount:4,readSeconds:120};
   if(write){await store.replace([expected]);await putCover(id,new Blob([token],{type:'image/jpeg'}));}
   const record=await store.get(id),cover=await getCoverBlob(id);
   return !!record&&record.id===id&&record.url===expected.url&&record.title===expected.title&&record.progress?.page===37&&record.openCount===4&&record.readSeconds===120&&cover?.type==='image/jpeg'&&await cover.text()===token;
  },{write,token:sentinel}),'verify reading data');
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
 const beforePolicy=await policy.evaluate(readPolicyRows);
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
  const pages=new Set(context.pages()),newPages=[],newTargets=[];
  const observer=await browser.newBrowserCDPSession();
  await observer.send('Target.setDiscoverTargets',{discover:true});
  const initialTargets=new Set((await observer.send('Target.getTargets')).targetInfos.map(t=>t.targetId));
  const pageCreated=p=>newPages.push(p.url());
  observer.on('Target.targetCreated',({targetInfo:t})=>{if(t.type==='page'&&!initialTargets.has(t.targetId))newTargets.push(t.targetId);});
  context.on('page',pageCreated);
  try{await windows.verifyAutomaticPolicyRefresh({
   meta,processId:()=>child?.exitCode===null&&child?.signalCode===null?child.pid:null,
   read:async()=>{
    const rows=await readPolicy();
    if(before){await writeFile(join(evidence,'policy-before.json'),JSON.stringify(rows,null,2));before=false;}
    return rows;
   },
   apply:async()=>{await windows.applyPolicy(meta,evidence);result.windowsPolicyConfigured=true;},
   refresh:async()=>{result.silentRefresh=await windows.refreshPolicy(evidence,executable,profileDir);},
   assertQuiet:()=>{
    assert.equal(newPages.length,0,'silent authorization opened a new page');
    assert.equal(newTargets.length,0,'silent authorization opened a transient page target');
    assert.equal(context.pages().length,pages.size,'silent authorization changed page count');
    assert.ok([...pages].every(p=>!p.isClosed()),'silent authorization closed an existing page');
   },
   wait:until
  });}finally{
   context.off('page',pageCreated);
   await writeFile(join(evidence,'silent-refresh-pages.json'),JSON.stringify({newPages,newTargets},null,2));
   await observer.detach();
  }
  result.automaticPolicyRefreshConfirmed=true;
 }else{
  await policy.bringToFront();
  const beforeRefresh=await policy.evaluate(readPolicyRows);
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
 await bounded(()=>closeExtensionViews(context,meta.id),'close initial extension views');
 enterStage('continuous-native-update');
 assert.ok(meta.fullPayload,'continuous upgrades require complete product payload');
 assert.ok(await readingData(true),'could not seed record and IndexedDB cover');
 const seriesPid=child.pid;
 result.continuousBrowserPid=seriesPid;
 let checkPage;
 const statusUrl='chrome-extension://'+meta.id+'/status.html';
 try{
  await verifyNativeSeries({
   versions:meta.versions,
   processId:()=>child?.exitCode===null&&child?.signalCode===null?child.pid:null,
   verify:async version=>{
    await until(()=>checkVersion(version),25000,'running version '+version+' not verified');
    if(version!==initialVersion){
     const p=await page(statusUrl);
     try{assert.equal(await bounded(()=>p.evaluate(async()=> (await chrome.storage.local.get('ornaCiNativeReload')).ornaCiNativeReload),'read reload marker'),version,'reload handler was not executed for running version');}
     finally{await bounded(()=>p.close(),'close verification view',5000);}
    }
    return true;
   },
   publish:async version=>{
    await bounded(()=>closeExtensionViews(context,meta.id),'close old extension views');
    assert.ok(!updatePackagePresent(await updateEvidence(),version),'target was already staged before publication');
    await offerUpdate(root,version);
    console.log('Published native update target:',version);
   },
   request:async version=>{
    checkPage=await page(statusUrl);
    assert.equal(await checkPage.locator('#ready').textContent(),'','unexpected preexisting ready event');
    await checkPage.locator('#check').click({timeout:5000});
    const raw=await until(()=>checkPage.locator('#result').textContent({timeout:1000}),30000,'native update callback missing');
    console.log('Native update check:',version,raw);
    const observed=JSON.parse(raw);
    await writeFile(join(evidence,'update-check-'+version+'.json'),JSON.stringify(observed,null,2));
    if(observed.error)throw Error('native update error: '+observed.error);
    return observed;
   },
   ready:async version=>{
    const ready=await until(()=>checkPage.locator('#ready').textContent({timeout:1000}),90000,'onUpdateAvailable missing for '+version);
    const staged=await updateEvidence();
    await writeFile(join(evidence,'update-staged-'+version+'.json'),JSON.stringify(staged,null,2));
    assert.ok(updatePackagePresent(staged,version),'ready event did not correspond to staged package');
    return ready;
   },
   activate:async version=>{
    assert.equal(await checkPage.locator('#ready').textContent(),version);
    // This is the real extension's runtime.reload(), not browser restart,
    // installation, preference editing, or a second requestUpdateCheck.
    // Await the async handler before closing the view: the reload marker
    // must be committed, then the native reload invoked. Chromium may
    // destroy this execution context before the evaluation returns.
    try{await bounded(()=>checkPage.evaluate(()=>document.querySelector('#activate').onclick()),'activate ready version',8000);}
    catch(e){
     if(!checkPage.isClosed()&&!/Execution context was destroyed|Target page, context or browser has been closed/.test(e.message))throw e;
     console.log('Reload ended the old extension context:',e.message);
    }
    finally{
     if(!checkPage.isClosed())await bounded(()=>checkPage.close(),'close old status view',5000);
     checkPage=null;
    }
   },
   retain:()=>readingData(),
   record:async round=>{
    result.continuousUpgrades.push(round);
    await writeFile(join(evidence,'continuous-upgrades.json'),JSON.stringify(result.continuousUpgrades,null,2));
    await writeFile(join(evidence,'update-state-'+round.to+'.json'),JSON.stringify(await updateEvidence(),null,2));
    console.log('Continuous native upgrade round:',JSON.stringify(round));
   }
  });
 }finally{if(checkPage&&!checkPage.isClosed())await bounded(()=>checkPage.close(),'close check page',5000).catch(()=>{});}
 assert.equal(result.continuousUpgrades.length,5);
 assert.equal(child.pid,seriesPid,'continuous upgrade changed browser process');
 result.continuousUpgradeVerified=true;
 result.updated=true;
 result.updateDownloaded=true;
 result.updateCheck=result.continuousUpgrades[0].nativeCheck;
 result.activationMode='extension-reload';
 result.dataRetained=true;
 enterStage('updated-restart');
 await stop();await launch();
 const finalVersion=meta.versions.at(-1);
 await until(()=>checkVersion(finalVersion),45000,'final version did not survive restart');
 assert.ok(await readingData(),'record and cover did not survive restart');
 result.updatedRestartConfirmed=true;
 result.continuousRestartConfirmed=true;
 result.finalVersion=finalVersion;
 if(win){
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
 }
 enterStage('passed');
}catch(error){
 result.error=error.message;
 console.error('Stage failed:',stage,error);
 await screenshot('failure');
 if(context&&['continuous-native-update','updated-restart'].includes(stage)){
  try{await writeFile(join(evidence,'update-failure-state.json'),JSON.stringify(await updateEvidence(),null,2));}catch{}
  try{const p=await page(scheme+'://extensions/');await sleep(1000);await snapshot(p,'extensions');}catch(e){console.error('extensions',e.message);}
 }
 if(context&&stage==='windows-uninstall'){
  try{const p=context.pages().find(p=>p.url().startsWith('edge://extensions/'));if(p)await snapshot(p,'windows-uninstall-failure');}catch(e){console.error('uninstall evidence',e.message);}
 }
 if(context&&stage==='website-install'){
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
  try{windows.unrelatedPolicy('cleanup',evidence);result.unrelatedPolicyCleaned=true;}
  catch(e){result.unrelatedPolicyCleaned=false;result.unrelatedPolicyCleanupError=e.message;if(stage==='passed')enterStage('cleanup');console.error('Windows unrelated policy cleanup:',e.message);process.exitCode=1;}
  try{windows.removePolicy(evidence);result.windowsPolicyCleaned=true;}
  catch(e){result.windowsPolicyCleaned=false;result.cleanupError=e.message;if(stage==='passed')enterStage('cleanup');console.error('Windows test policy cleanup:',e.message);process.exitCode=1;}
 }
 if(!win&&result.profileInstalled)try{command('profiles',['remove','-identifier',meta.profile]);}catch(e){result.profileCleanupError=e.message;console.error('test profile removal:',e.message);if(stage==='passed')enterStage('cleanup');process.exitCode=1;}
 await report();
 // A detached Playwright transport may still own an event-loop handle.
 // All evidence is persisted; exit explicitly so R2 cleanup can run.
 await bounded(()=>new Promise(resolve=>process.stdout.write('',resolve)),'flush report',2000).catch(()=>{});
 process.exit(process.exitCode??0);
}
