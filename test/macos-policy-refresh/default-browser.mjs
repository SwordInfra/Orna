// A real default Edge data directory cannot use remote-debugging switches in
// current Edge. Observe its existing tabs and export the actual policy cache
// via normal browser UI in an isolated hosted runner instead.
import assert from 'node:assert/strict';
import {spawn,execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile,writeFile,mkdir,rename,readdir} from 'node:fs/promises';
import {openSync,closeSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {homedir} from 'node:os';
import {setTimeout as sleep} from 'node:timers/promises';
import {pollUntil} from '../crx-acceptance/deadline.mjs';
import {screenAction} from '../crx-acceptance/profile-ui.mjs';
import {policyConfirmed} from '../crx-acceptance/policy-state.mjs';
import {nativeRefreshArgs,exportedPolicyRows} from './native-refresh.mjs';
import {chooseEdgeLaunchConsent,edgeSignatureVerificationArgs} from './launch-consent.mjs';
import {waitForDesktopPid} from './process.mjs';
import {policyViewSnapshot,policyControls,samePolicyView,newTabAddressPoint,preparePolicyObserver} from './default-view.mjs';

assert.equal(process.platform,'darwin');
assert.equal(process.env.GITHUB_ACTIONS,'true');
assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted','default profile test requires disposable hosted runner');
const root=resolve(process.argv[2]),evidence=join(root,'evidence');
await mkdir(evidence,{recursive:true});
const meta=JSON.parse(await readFile(join(root,'metadata.json'),'utf8'));
const exe='/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge';
const cmd=(bin,args,timeout=15000)=>execFileSync(bin,args,{encoding:'utf8',timeout}).trim();
const processList=()=>cmd('/bin/ps',['-axww','-o','pid=,command=']);
const roots=()=>processList().split('\n').filter(row=>/^\s*\d+\s+/.test(row)&&(row.replace(/^\s*\d+\s+/,'')===exe||row.replace(/^\s*\d+\s+/,'').startsWith(exe+' '))&&!/(?:^|\s)--type(?:=|\s|$)/.test(row));
const windowTool=join(root,'desktop-window');
const selectPolicy=()=>cmd(windowTool,['activate',String(result.pid)]);
const windowIds=()=>JSON.parse(cmd(windowTool,['windows',String(result.pid)]));
const result={mode:'native-default',profileInstalled:false,qualified:false,observation:'native-window-and-visible-tab-snapshots'};
let launcher,launchError,installed=false;
const downloadDirs=[join(homedir(),'Downloads'),join(homedir(),'Desktop'),join(homedir(),'Documents'),homedir(),root];
async function exportsFound(){
 const matches=[];
 for(const dir of downloadDirs){
  try{for(const name of await readdir(dir))if(/^policies(?: \(\d+\))?\.json$/i.test(name))matches.push(join(dir,name));}catch(e){if(e.code!=='ENOENT')throw e;}
 }
 return [...new Set(matches)];
}
function readScreen(name,modal=false){
 const path=join(evidence,name+'.png');
 cmd('/usr/sbin/screencapture',['-x',path]);
 const recognizer=join(root,'recognize');
 const lines=JSON.parse(cmd(recognizer,modal?[path,'modal']:[path]));
 if(!modal&&/policy|observer-page|(?:original|final|during-refresh)-view/i.test(name)){
  const focused=JSON.parse(cmd(recognizer,[path,'policy']));
  for(const line of focused){
   if(!lines.some(other=>other.text.trim()===line.text.trim()&&Math.abs(other.x-line.x)<12&&Math.abs(other.y-line.y)<8))lines.push(line);
  }
 }
 // Preserve the recognizer's actual output, not just the screenshot.
 writeFileSync(join(evidence,name+'.json'),JSON.stringify(lines,null,2));
 return lines;
}
function click(line){cmd('cliclick',['c:'+line.x+','+line.y]);}
async function exportPolicies(name){
 assert.equal((await exportsFound()).length,0,'fixture must not overwrite existing exported policies');
 selectPolicy();
 await pollUntil(()=>{
  const lines=readScreen(name+'-page');
  const controls=policyControls(lines);
  if(!controls)return false;
  cmd(windowTool,['frontmost',String(result.pid)]);
  click(controls.exportButton);return true;
 },20000,'policy export button');
 let saved=false;
 const file=await pollUntil(async()=>{
  const files=await exportsFound();
  assert.ok(files.length<=1,'ambiguous policy export');
  if(files.length===1){
   try{
    const parsed=JSON.parse(await readFile(files[0],'utf8'));
    if(parsed.edgePolicies||parsed.chromePolicies)return files[0];
   }catch{}
  }
  if(!saved){
   const lines=readScreen(name+'-save');
   const text=lines.map(l=>l.text).join(' ');
   const button=lines.find(l=>l.text.trim()==='Save');
   if(button&&/policies(?:\.json)?\b/i.test(text)&&/Save As/i.test(text)){click(button);saved=true;}
  }
  return false;
 },20000,'live Edge policy JSON file');
 const dest=join(evidence,name+'.json');
 await rename(file,dest);
 const doc=JSON.parse(await readFile(dest,'utf8'));
 assert.ok(doc.edgePolicies||doc.chromePolicies,'not an Edge policy export');
 return exportedPolicyRows(doc);
}
const snapshot=name=>({view:policyViewSnapshot(readScreen(name)),windows:windowIds()});
const snapshotReady=name=>pollUntil(()=>{const state=snapshot(name);return state.view&&state.windows.length>0?state:false;},20000,'visible policy observer and original window');
try{
 assert.equal(roots().length,0,'no existing Edge browser may be reused by default-profile test');
 assert.equal((await exportsFound()).length,0);
 const enrollment=cmd('profiles',['status','-type','enrollment']);
 assert.match(enrollment,/MDM enrollment:\s*No/i);
 assert.match(enrollment,/Enrolled via DEP:\s*No/i);
 assert.ok(!cmd('profiles',['list','-type','configuration']).includes(meta.profile));
 // Use the same verified LaunchServices startup that succeeded in run
 // 47072912320. Never send AppleEvents to Edge or change Automation settings.
 execFileSync('/usr/bin/codesign',edgeSignatureVerificationArgs(),{encoding:'utf8',timeout:90000});
 result.edgeSignatureVerified=true;
 const log=openSync(join(evidence,'browser.log'),'a');
 try{
  const stdout=join(evidence,'edge-stdout.log'),stderr=join(evidence,'edge-stderr.log');
  await writeFile(stdout,'');await writeFile(stderr,'');
  launcher=spawn('/usr/bin/open',['-n','-a','/Applications/Microsoft Edge.app','--stdin','/dev/null','--stdout',stdout,'--stderr',stderr,'--args','--no-first-run','--no-default-browser-check','--enable-logging=stderr','edge://policy/'],{stdio:['ignore',log,log]});
  launcher.on('error',error=>{launchError=error;});
 }finally{closeSync(log);}
 const pid=await waitForDesktopPid({
  readPid:()=>{const rows=roots();assert.ok(rows.length<=1);return rows.length?Number(rows[0].trim().split(/\s+/)[0]):null;},
  launcherState:()=>({exitCode:launcher.exitCode,signalCode:launcher.signalCode,error:launchError})
 });
 result.pid=pid;
 const sameRoot=()=>roots().some(row=>Number(row.trim().split(/\s+/)[0])===pid);
 console.log('Default Edge started, PID',pid);
 const initialView=await pollUntil(async()=>{
  assert.ok(sameRoot(),'original browser process not running');
  let lines=readScreen('startup-latest');
  if(!result.firstOpenConsent){
   let action=chooseEdgeLaunchConsent(lines);
   if(!action){const modal=readScreen('startup-modal',true);action=chooseEdgeLaunchConsent(modal);if(action)lines=modal;}
   await writeFile(join(evidence,'startup-text.json'),JSON.stringify(lines,null,2));
   if(action){
    await writeFile(join(evidence,'launch-consent-text.json'),JSON.stringify(lines,null,2));
    click(action);result.firstOpenConsent=true;
    console.log('Accepted ordinary first-open confirmation for signature-verified Microsoft Edge');
    return false;
   }
  }
  // Record the most recent OCR evidence even after first-open consent.
  await writeFile(join(evidence,'startup-text.json'),JSON.stringify(lines,null,2));
  if(policyViewSnapshot(lines))return {ready:true};
  const address=newTabAddressPoint(lines);
  if(address&&windowIds().length>0)return {address};
  return false;
 },240000,'default Edge window after ordinary app verification',2000);
 if(!initialView.ready){
  await preparePolicyObserver({
   address:initialView.address,
   assertForeground:()=>cmd(windowTool,['frontmost',String(pid)]),
   click,
   type:async value=>{await sleep(300);cmd('cliclick',['t:'+value]);},
   capture:async()=>{
    try{
     const lines=readScreen('observer-address-typed');
     await writeFile(join(evidence,'observer-address-typed.json'),JSON.stringify(lines,null,2));
    }catch(e){console.log('Address OCR diagnostic:',e.message);}
   },
   submit:()=>cmd('cliclick',['kp:return'])
  });
  result.preparedExistingTab=true;
  console.log('Navigated the existing first-run tab before authorization');
  await pollUntil(()=>policyViewSnapshot(readScreen('observer-page-ready')),20000,'policy observer navigation',1000);
 }
 result.before=await exportPolicies('policy-before');
 assert.equal(policyConfirmed(result.before,meta),false);
 assert.equal(result.before.length,0,'test authorization unexpectedly present');
 cmd('open',[join(root,'test.mobileconfig')]);
 await sleep(2500);
 cmd('open',['x-apple.systempreferences:com.apple.Profiles-Settings.extension']);
 const state={};
 await pollUntil(()=>{
  if(cmd('profiles',['list','-type','configuration']).includes(meta.profile)){installed=true;return true;}
  try{console.log(screenAction({app:'System Settings',mode:'profile',title:meta.profileTitle,evidence,recognizer:join(root,'recognize'),state}));}catch(e){console.log('profile UI:',e.message);}
  return false;
 },65000,'ordinary profile consent');
 result.profileInstalled=true;
 result.afterProfile=await exportPolicies('policy-after-profile');
 result.alreadyActive=policyConfirmed(result.afterProfile,meta);
 selectPolicy();
 result.originalView=await snapshotReady('original-view');
 const changed=[];
 const sample=name=>{
  assert.ok(sameRoot(),'browser process changed');
  const view=snapshot(name);
  if(view.view&&!samePolicyView(result.originalView,view))changed.push(view);
  return view;
 };
 const args=nativeRefreshArgs();
 result.refreshArgs=args;
 const started=Date.now();
 // Execute the exact no-directory-override command intended for the user's
 // default browser. Never invoke Reload Policies or restart Edge.
 let finished=false;
 const invocation=promisify(execFile)(exe,args,{timeout:20000}).then(r=>({status:0,stdout:r.stdout,stderr:r.stderr}),e=>({status:e.code,signal:e.signal,stdout:e.stdout,stderr:e.stderr,message:e.message})).finally(()=>{finished=true;});
 while(!finished){sample('during-refresh');await sleep(250);}
 result.invocation=await invocation;
 assert.equal(result.invocation.status,0);
 // Wait for the existing policy observer to show the active policy names.
 // The exact values and scope are verified from its exported JSON, not OCR.
 await pollUntil(()=>{
  sample('native-policy-view');
  const lines=readScreen('native-policy');
  const text=lines.map(l=>l.text).join(' ').replace(/\s+/g,'');
  return text.includes('ExtensionInstallAllowlist')&&text.includes('ExtensionInstallSources');
 },30000,'live policy names after native refresh');
 result.rows=await exportPolicies('policy-after');
 result.readyAtMs=Date.now()-started;
 result.finalView=await snapshotReady('final-view');
 result.changedViews=changed;
 result.sameProcessAndTabs=sameRoot()&&samePolicyView(result.originalView,result.finalView)&&changed.length===0;
 result.qualified=policyConfirmed(result.rows,meta)&&result.sameProcessAndTabs&&result.invocation.status===0;
 console.log('MAC_NATIVE_DEFAULT_RESULT',JSON.stringify(result));
 assert.equal(result.qualified,true,'default Edge native refresh must activate exact policies without changing original tabs or process');
}catch(e){result.error=e.message;process.exitCode=1;console.error(e);try{readScreen('failure-desktop');}catch{}}
finally{
 if(launcher){
  result.launcher={exitCode:launcher.exitCode,signalCode:launcher.signalCode,error:launchError?.message};
  if(launcher.exitCode===null&&launcher.signalCode===null)launcher.kill();
  try{const rows=roots();if(rows.length===1){const pid=Number(rows[0].trim().split(/\s+/)[0]);if(!result.pid||pid===result.pid){process.kill(pid,'SIGTERM');await sleep(1000);}}}catch(e){result.browserCleanupError=e.message;process.exitCode=1;}
 }
 if(installed)try{cmd('profiles',['remove','-identifier',meta.profile]);}catch(e){result.cleanupError=e.message;process.exitCode=1;}
 await writeFile(join(evidence,'result.json'),JSON.stringify(result,null,2));
 process.exit(process.exitCode??0);
}
