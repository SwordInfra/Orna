import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {spawn,execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile,writeFile,mkdir,stat,realpath,readdir} from 'node:fs/promises';
import {userInfo} from 'node:os';
import {findOwnedEdgePid,waitForDesktopPid,reserveLoopbackPort} from './process.mjs';
import {chooseEdgeLaunchConsent,edgeSignatureVerificationArgs} from './launch-consent.mjs';
import {nativeRefreshArgs,nativeRefreshQualified} from './native-refresh.mjs';
import {passiveQualified,PASSIVE_BUDGET_MS} from './passive.mjs';
import {managedPreferenceHandles,diagnosticControlQualified} from './watcher.mjs';
import {probeDirectInstall} from './direct-install.mjs';
import {fixtureSpec} from '../crx-acceptance/r2-fixture.mjs';
import {openSync,closeSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {readPolicyRows,policyConfirmed} from '../crx-acceptance/policy-state.mjs';
import {screenAction} from '../crx-acceptance/profile-ui.mjs';
import {pollUntil,within} from '../crx-acceptance/deadline.mjs';
assert.equal(process.platform,'darwin');
assert.equal(process.env.GITHUB_ACTIONS,'true');
const root=resolve(process.argv[2]),mode=process.argv[3],evidence=join(root,'evidence');
assert.ok(['passive','native','passive-launchservices','passive-direct-launchservices','passive-diagnostic-launchservices','direct-install-launchservices','native-launchservices'].includes(mode));
await mkdir(evidence,{recursive:true});
const meta=JSON.parse(await readFile(join(root,'metadata.json'),'utf8'));
const executable='/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge';
const profileDir=join(await realpath(root),'browser');
assert.ok(!/\s/.test(profileDir),'disposable CI path must be whitespace-free for process inspection');
const cmd=(bin,args)=>execFileSync(bin,args,{encoding:'utf8',timeout:15000}).trim();
const enrollment=cmd('profiles',['status','-type','enrollment']);
assert.match(enrollment,/MDM enrollment:\s*No/i);
assert.match(enrollment,/Enrolled via DEP:\s*No/i);
assert.ok(!cmd('profiles',['list','-type','configuration']).includes(meta.profile));
const result={mode,profileFormat:meta.profileFormat,profileInstalled:false,qualified:false};
let child,browser,observer,installed=false,desktopPid,launcher,launchError;
const desktop=mode.endsWith('-launchservices');
const native=mode.startsWith('native');
const diagnostic=mode==='passive-diagnostic-launchservices';
const directInstall=mode==='direct-install-launchservices';
if(directInstall)fixtureSpec(meta);
result.observationBudgetMs=native?30000:PASSIVE_BUDGET_MS;
assert.equal(meta.profileFormat,mode==='passive-direct-launchservices'?'direct':'mcx');
const processList=()=>cmd('/bin/ps',['-axww','-o','pid=,command=']);
const ownedPid=()=>findOwnedEdgePid(processList(),executable,profileDir);
const isRunning=pid=>desktop ? Number.isSafeInteger(pid)&&ownedPid()===pid : child?.pid===pid&&child.exitCode===null&&child.signalCode===null;
// Read-only evidence from the original browser PID. Open descriptors are
// evidence of watched paths, not proof that a notification was delivered.
function watcherSnapshot(pid){
 const snapshot={};
 for(const [key,bin,args] of [
  ['login','/bin/ps',['-p',String(pid),'-o','login=']],
  ['consoleUser','/usr/bin/stat',['-f','%Su','/dev/console']],
  ['handles','/usr/sbin/lsof',['-a','-p',String(pid),'-Fn']]
 ]){
  try{
   const out=execFileSync(bin,args,{encoding:'utf8',timeout:5000,maxBuffer:8*1024*1024}).trim();
   snapshot[key]=key==='handles'?managedPreferenceHandles(out):out;
  }catch(e){snapshot[key+'Error']=String(e.code||e.status||'unavailable');}
 }
 return snapshot;
}
async function preferenceFiles(){
 const user=userInfo().username;
 const paths=['/Library/Managed Preferences/'+user+'/com.microsoft.Edge.plist','/Library/Managed Preferences/com.microsoft.Edge.plist'];
 return Promise.all(paths.map(async path=>{
  try{const s=await stat(path);return {path,exists:true,mtimeMs:s.mtimeMs,size:s.size};}
  catch(e){return {path,exists:false,error:e.code};}
 }));
}
try{
 await mkdir(profileDir,{recursive:true});
 const desktopPort=desktop?await reserveLoopbackPort():0;
 result.requestedDebugPort=desktopPort;
 const args=['--user-data-dir='+profileDir,'--remote-debugging-port='+desktopPort,'--no-first-run','--no-default-browser-check','--enable-logging=stderr','about:blank'];
 assert.equal(ownedPid(),null,'disposable data directory must not have an existing browser');
 result.preferenceFilesBeforeLaunch=await preferenceFiles();
 if(desktop){
  // Verify the specific Microsoft-signed application before handling its
  // ordinary first-open consent on this disposable runner. Do not change
  // quarantine, Gatekeeper, security policy, or the user's browser.
  execFileSync('/usr/bin/codesign',edgeSignatureVerificationArgs(),{encoding:'utf8',timeout:90000});
  console.log('Microsoft Edge signature verified against pinned bundle and team identity');
  result.edgeSignatureVerified=true;
  // Launch through LaunchServices instead of the Actions shell, preserving
  // a unique test directory. No product launch or preferences are modified.
  const log=openSync(join(evidence,'browser.log'),'a');
  try{
   // open supports explicit redirection for the application itself.
   // Redirecting only the launcher would miss early browser diagnostics.
   const stdout=join(evidence,'edge-stdout.log'),stderr=join(evidence,'edge-stderr.log');
   await writeFile(stdout,'');await writeFile(stderr,'');
   launcher=spawn('/usr/bin/open',['-n','-a','/Applications/Microsoft Edge.app','--stdin','/dev/null','--stdout',stdout,'--stderr',stderr,'--args',...args],{stdio:['ignore',log,log]});
   launcher.on('error',error=>{launchError=error;});
  }finally{closeSync(log);}
  desktopPid=await waitForDesktopPid({
   readPid:ownedPid,
   launcherState:()=>({exitCode:launcher.exitCode,signalCode:launcher.signalCode,error:launchError})
  });
  console.log('LaunchServices started owned Edge PID',desktopPid);
 }else{
  const log=openSync(join(evidence,'browser.log'),'a');
  try{child=spawn(executable,args,{stdio:['ignore',log,log]});}
  finally{closeSync(log);}
 }
 const pid=desktop?desktopPid:child.pid;
 result.pid=pid;
 result.processSession=cmd('/bin/ps',['-p',String(pid),'-o','pid=,ppid=,uid=,tty=,command=']);
 // A fresh hosted runner may display Gatekeeper's normal application
 // verification progress window before dyld initializes Edge. The captured
 // screenshot and process sample from run 47063345812 confirm this.
 // Allow that OS verification to finish without disabling or bypassing it.
 const cdpStartupMs=desktop?240000:30000;
 let lastStartupReport=Date.now(),lastConsentProbe=0;
 const port=await pollUntil(async()=>{
  assert.ok(isRunning(pid),'original browser process not running');
  if(desktop&&!result.firstOpenConsent&&Date.now()-lastConsentProbe>=5000){
   lastConsentProbe=Date.now();
   const screen=join(evidence,'launch-consent-latest.png');
   cmd('/usr/sbin/screencapture',['-x',screen]);
   let lines=JSON.parse(cmd(join(root,'recognize'),[screen]));
   let action=chooseEdgeLaunchConsent(lines);
   if(!action){lines=JSON.parse(cmd(join(root,'recognize'),[screen,'modal']));action=chooseEdgeLaunchConsent(lines);}
   await writeFile(join(evidence,'launch-consent-latest.json'),JSON.stringify(lines,null,2));
   if(action){
    await writeFile(join(evidence,'launch-consent-text.json'),JSON.stringify(lines,null,2));
    await writeFile(join(evidence,'launch-consent-before.png'),await readFile(screen));
    cmd('cliclick',['c:'+action.x+','+action.y]);
    result.firstOpenConsent=true;
    console.log('Accepted ordinary first-open confirmation for signature-verified Microsoft Edge');
   }
  }
  if(desktop&&Date.now()-lastStartupReport>=30000){
   lastStartupReport=Date.now();
   console.log('Waiting for normal macOS app verification / Edge CDP',pid);
   try{cmd('/usr/sbin/screencapture',['-x',join(evidence,'startup-'+lastStartupReport+'.png')]);}catch{}
  }
  // The LaunchServices path uses an explicit port rather than requiring
  // creation of DevToolsActivePort. Accept only our disposable Edge PID.
  const port=desktop?desktopPort:Number((await readFile(join(profileDir,'DevToolsActivePort'),'utf8')).split('\n')[0]);
  assert.ok(Number.isInteger(port)&&port>0&&port<65536,'invalid CDP port');
  const response=await fetch('http://127.0.0.1:'+port+'/json/version',{signal:AbortSignal.timeout(1000)});
  if(!response.ok)return false;
  if(desktop){
   const listener=cmd('/usr/sbin/lsof',['-nP','-a','-p',String(pid),'-iTCP:'+port,'-sTCP:LISTEN','-t']);
   assert.ok(listener.split(/\s+/).includes(String(pid)),'CDP listener must belong to the original browser');
  }
  return port;
 },cdpStartupMs,'Edge CDP endpoint ready');
 browser=await chromium.connectOverCDP('http://127.0.0.1:'+port,{noDefaults:true});
 const ctx=browser.contexts()[0],policy=await ctx.newPage();
 await policy.goto('edge://policy/');
 await policy.getByRole('button',{name:/reload policies/i}).waitFor({timeout:15000});
 const read=()=>policy.evaluate(readPolicyRows);
 result.before=await read();
 assert.equal(policyConfirmed(result.before,meta),false);
 const install=await ctx.newPage();
 if(directInstall){
  const response=await install.goto(meta.installUrl,{waitUntil:'domcontentloaded',timeout:15000});
  assert.ok(response?.ok()&&response.url()===meta.installUrl);
  assert.equal(new URL(response.url()).protocol,'https:');
  assert.ok((await response.securityDetails())?.issuer,'trusted HTTPS fixture required');
  await install.locator('#install').waitFor({state:'visible',timeout:10000});
  result.https=true;
 }else await install.goto('about:blank');
 await install.bringToFront();
 const originalPages=new Set(ctx.pages());
 result.processSession=cmd('/bin/ps',['-p',String(pid),'-o','pid=,ppid=,uid=,tty=,command=']);
 observer=await browser.newBrowserCDPSession();
 await observer.send('Target.setDiscoverTargets',{discover:true});
 const originalTargets=new Set((await observer.send('Target.getTargets')).targetInfos.map(t=>t.targetId));
 const newTargets=[],newPages=[];
 observer.on('Target.targetCreated',({targetInfo:t})=>{if(t.type==='page'&&!originalTargets.has(t.targetId))newTargets.push({id:t.targetId,url:t.url});});
 ctx.on('page',p=>newPages.push(p.url()));
 result.edgeVersion=browser.version();
 result.pid=pid;
 if(diagnostic)result.watcherBefore=watcherSnapshot(pid);
 cmd('open',[join(root,'test.mobileconfig')]);
 await sleep(2500);
 cmd('open',['x-apple.systempreferences:com.apple.Profiles-Settings.extension']);
 const state={};
 await pollUntil(()=>{
  const profiles=cmd('profiles',['list','-type','configuration']);
  if(profiles.includes(meta.profile)){installed=true;return true;}
  try{console.log(screenAction({app:'System Settings',mode:'profile',title:meta.profileTitle,evidence,recognizer:join(root,'recognize'),state}));}catch(e){console.log('profile UI:',e.message);}
  return false;
 },65000,'ordinary profile consent');
 result.profileInstalled=true;
 const started=Date.now();
 result.preferenceFilesAfterInstall=await preferenceFiles();
 // Mimic returning to the installation tab, without clicking policy reload.
 await install.bringToFront();
 result.afterProfile=await read();
 result.alreadyActive=policyConfirmed(result.afterProfile,meta);
 if(directInstall){
  const probe=()=>probeDirectInstall({ctx,install,meta,profileDir,started,read,https:result.https,
   isOriginal:()=>isRunning(pid)&&[...originalPages].every(p=>!p.isClosed()),
   consent:()=>screenAction({app:'Microsoft Edge',mode:'browser',title:meta.title,evidence,recognizer:join(root,'recognize')}).startsWith('clicked ')
  });
  result.directInstall=await probe();
  // Freeze the no-refresh verdict before a separate, known native positive control.
  result.qualified=result.directInstall.qualified;
  result.newTargets=[...newTargets];result.newPages=[...newPages];
  result.sameProcessAndTabs=isRunning(pid)&&[...originalPages].every(p=>!p.isClosed());
  if(!result.qualified&&!result.directInstall.runtime&&result.directInstall.consentAtMs===undefined&&result.sameProcessAndTabs){
   const control={before:await read()};
   result.nativeControl=control;
   if(!policyConfirmed(control.before,meta)){
    const r=await promisify(execFile)(executable,nativeRefreshArgs(profileDir),{timeout:20000});
    control.invocation={status:0,stdout:r.stdout,stderr:r.stderr};
    await pollUntil(async()=>policyConfirmed(await read(),meta),10000,'native control policy activation');
    // The first failed download must not be mistaken for passive success.
    const controlStarted=Date.now();
    control.install=await probeDirectInstall({ctx,install,meta,profileDir,started:controlStarted,read,https:result.https,
     isOriginal:()=>isRunning(pid)&&[...originalPages].every(p=>!p.isClosed()),
     consent:()=>screenAction({app:'Microsoft Edge',mode:'browser',title:meta.title,evidence,recognizer:join(root,'recognize')}).startsWith('clicked ')
    });
   }else control.skipped='Policies active after initial attempt';
  }
  console.log('MAC_POLICY_REFRESH_RESULT',JSON.stringify(result));
 }else{
 if(native){
  try{
   const r=await promisify(execFile)(executable,nativeRefreshArgs(profileDir),{timeout:20000});
   result.invocation={status:0,stdout:r.stdout,stderr:r.stderr};
  }catch(e){result.invocation={status:e.code,signal:e.signal,stdout:e.stdout,stderr:e.stderr,message:e.message};}
 }
 // Never click Reload Policies or reload the observer page during this probe.
 const end=native?Date.now()+result.observationBudgetMs:started+result.observationBudgetMs;
 let rows;
 do{
  rows=await read();
  if(policyConfirmed(rows,meta)){result.readyAtMs=Date.now()-started;break;}
  await sleep(500);
 }while(Date.now()<end);
 await sleep(2000);
 result.rows=await read();
 result.newTargets=[...newTargets];result.newPages=[...newPages];
 result.sameProcessAndTabs=isRunning(pid)&&ctx.pages().length===originalPages.size&&[...originalPages].every(p=>!p.isClosed());
 result.qualified=native?nativeRefreshQualified(result,meta):passiveQualified(result,meta);
 result.observedAtMs=Date.now()-started;
 await policy.screenshot({path:join(evidence,'policy.png')}).catch(()=>{});
 if(diagnostic)result.watcherAfter=watcherSnapshot(pid);
 // Freeze the zero-page verdict before opening a diagnostic observer.
 // A fresh policy page can distinguish a stale UI from an inactive cache.
 // Its result cannot qualify a failed passive probe.
 if(!result.qualified&&isRunning(pid)){
  // The passive evidence was copied before opening this diagnostic tab.
  const fresh=await ctx.newPage();
  try{
   await fresh.goto('edge://policy/');
   await fresh.getByRole('button',{name:/reload policies/i}).waitFor({timeout:15000});
   result.freshObserverRows=await fresh.evaluate(readPolicyRows);
   result.freshObserverActive=policyConfirmed(result.freshObserverRows,meta);
  }finally{await fresh.close();}
 }
 // Only after the passive verdict is frozen, perform the known native
 // positive control against the same profile and original browser. This is
 // CI instrumentation, never a proposed user-facing command.
 if(diagnostic&&!result.qualified&&isRunning(pid)){
  const control={before:await read(),qualified:false};
  result.nativeControl=control;
  if(!result.freshObserverActive&&!policyConfirmed(control.before,meta)){
   const targetOffset=newTargets.length,pageOffset=newPages.length,controlStart=Date.now();
   try{
    const r=await promisify(execFile)(executable,nativeRefreshArgs(profileDir),{timeout:20000});
    control.invocation={status:0,stdout:r.stdout,stderr:r.stderr};
   }catch(e){control.invocation={status:e.code,signal:e.signal,message:e.message};}
   const end=controlStart+PASSIVE_BUDGET_MS;
   do{
    control.rows=await read();
    if(policyConfirmed(control.rows,meta)){control.readyAtMs=Date.now()-controlStart;break;}
    await sleep(500);
   }while(Date.now()<end);
   await sleep(2000);
   control.rows=await read();
   control.newTargets=newTargets.slice(targetOffset);
   control.newPages=newPages.slice(pageOffset);
   control.sameProcessAndTabs=isRunning(pid)&&ctx.pages().length===originalPages.size&&[...originalPages].every(p=>!p.isClosed());
   control.qualified=diagnosticControlQualified(control,meta);
  }else control.skipped='Policies became active only after the passive deadline';
 }
 console.log('MAC_POLICY_REFRESH_RESULT',JSON.stringify(result));
 // Native acceptance is a gate, not merely completion of an experiment.
 if(native)assert.equal(result.qualified,true,'Native refresh must activate both exact policies without changing the original process or tabs');
 }
}catch(e){
 result.error=e.message;process.exitCode=1;console.error(e);
 // Preserve the real desktop before closing the browser or removing the
 // fixture. A missing CDP endpoint must not conceal a native dialog.
 try{cmd('/usr/sbin/screencapture',['-x',join(evidence,'failure-desktop.png')]);}catch{}
 try{
  const rows=processList().split('\n').filter(line=>line.includes(profileDir));
  await writeFile(join(evidence,'failure-processes.txt'),rows.join('\n'));
  await writeFile(join(evidence,'failure-profile-files.json'),JSON.stringify(await readdir(profileDir),null,2));
  const pid=desktopPid||child?.pid;
  if(pid){
   try{cmd('/usr/bin/sample',[String(pid),'2','-file',join(evidence,'failure-process-sample.txt')]);}catch{}
  }
 }catch(diagnosticError){result.diagnosticError=diagnosticError.message;}
}
finally{
 if(observer)await observer.detach().catch(()=>{});
 if(browser)try{const c=await browser.newBrowserCDPSession();await within(()=>c.send('Browser.close'),5000,'browser close');}catch{}
 if(browser)await browser.close().catch(()=>{});
 if(child&&child.exitCode===null&&child.signalCode===null){child.kill();await sleep(1000);}
 if(launcher){
  result.launcher={exitCode:launcher.exitCode,signalCode:launcher.signalCode,error:launchError?.message};
  if(launcher.exitCode===null&&launcher.signalCode===null)launcher.kill();
  // Even if readiness timed out, remove only this experiment's browser root.
  try{const remaining=ownedPid();if(remaining&&(!desktopPid||remaining===desktopPid)){process.kill(remaining,'SIGTERM');await sleep(1000);}}
  catch(e){result.browserCleanupError=e.message;process.exitCode=1;}
 }
 if(installed)try{cmd('profiles',['remove','-identifier',meta.profile]);}catch(e){result.cleanupError=e.message;process.exitCode=1;}
 if(directInstall)for(const name of ['browser.log','edge-stdout.log','edge-stderr.log']){
  try{
   const file=join(evidence,name),raw=await readFile(file,'utf8');
   await writeFile(file,raw.replace(/(https:\/\/[^\s"'<>]+\.r2\.cloudflarestorage\.com\/[^\s"'<>?]+)\?[^\s"'<>]+/g,'$1?[redacted]'));
  }catch{}
 }
 await writeFile(join(evidence,'result.json'),JSON.stringify(result,null,2));
 process.exit(process.exitCode??0);
}
