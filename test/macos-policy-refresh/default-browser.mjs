// A real default Edge data directory cannot use remote-debugging switches in
// current Edge. Observe its existing tabs and export the actual policy cache
// via normal browser UI in an isolated hosted runner instead.
import assert from 'node:assert/strict';
import {spawn,execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile,writeFile,mkdir,rename,readdir} from 'node:fs/promises';
import {openSync,closeSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {homedir} from 'node:os';
import {setTimeout as sleep} from 'node:timers/promises';
import {pollUntil} from '../crx-acceptance/deadline.mjs';
import {screenAction} from '../crx-acceptance/profile-ui.mjs';
import {policyConfirmed} from '../crx-acceptance/policy-state.mjs';
import {nativeRefreshArgs,exportedPolicyRows} from './native-refresh.mjs';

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
const scripts=resolve('test/macos-policy-refresh/default-browser.applescript');
const tabs=()=>JSON.parse(cmd('osascript',[scripts,'tabs']));
const selectPolicy=()=>cmd('osascript',[scripts,'policy']);
const result={mode:'native-default',profileInstalled:false,qualified:false,observation:'native-tab-snapshots'};
let child,installed=false;
const downloadDirs=[join(homedir(),'Downloads'),join(homedir(),'Desktop'),join(homedir(),'Documents'),homedir(),root];
async function exportsFound(){
 const matches=[];
 for(const dir of downloadDirs){
  try{for(const name of await readdir(dir))if(/^policies(?: \(\d+\))?\.json$/i.test(name))matches.push(join(dir,name));}catch(e){if(e.code!=='ENOENT')throw e;}
 }
 return [...new Set(matches)];
}
function readScreen(name){
 const path=join(evidence,name+'.png');
 cmd('/usr/sbin/screencapture',['-x',path]);
 const lines=JSON.parse(cmd(join(root,'recognize'),[path]));
 return lines;
}
function click(line){cmd('cliclick',['c:'+line.x+','+line.y]);}
async function exportPolicies(name){
 assert.equal((await exportsFound()).length,0,'fixture must not overwrite existing exported policies');
 selectPolicy();
 await pollUntil(()=>{
  const lines=readScreen(name+'-page');
  const label=lines.find(l=>/^Export to JSON$/i.test(l.text.trim()));
  if(!label||!lines.some(l=>/^Reload Policies$/i.test(l.text.trim())))return false;
  click(label);return true;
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
const keys=items=>items.map(t=>t.window+':'+t.tab).sort();
try{
 assert.equal(roots().length,0,'no existing Edge browser may be reused by default-profile test');
 assert.equal((await exportsFound()).length,0);
 const enrollment=cmd('profiles',['status','-type','enrollment']);
 assert.match(enrollment,/MDM enrollment:\s*No/i);
 assert.match(enrollment,/Enrolled via DEP:\s*No/i);
 assert.ok(!cmd('profiles',['list','-type','configuration']).includes(meta.profile));
 const log=openSync(join(evidence,'browser.log'),'a');
 try{child=spawn(exe,['--no-first-run','--no-default-browser-check','--enable-logging=stderr','edge://policy/','about:blank'],{stdio:['ignore',log,log]});}finally{closeSync(log);}
 const pid=child.pid;
 result.pid=pid;
 const sameRoot=()=>child.exitCode===null&&child.signalCode===null&&roots().some(row=>Number(row.trim().split(/\s+/)[0])===pid);
 // Browser startup and all observer preparation take place before profile
 // install and before the original tab baseline is captured.
 await pollUntil(()=>{assert.ok(sameRoot());const items=tabs();return items.some(t=>/^edge:\/\/policy\/?$/.test(t.url))&&items.length>=1;},45000,'default Edge policy observer');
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
 result.originalTabs=tabs();
 const originalKeys=new Set(keys(result.originalTabs)),seen=new Set();
 const sample=()=>{assert.ok(sameRoot(),'browser process changed');for(const key of keys(tabs()))if(!originalKeys.has(key))seen.add(key);};
 const args=nativeRefreshArgs();
 result.refreshArgs=args;
 const started=Date.now();
 // Execute the exact no-directory-override command intended for the user's
 // default browser. Never invoke Reload Policies or restart Edge.
 let finished=false;
 const invocation=promisify(execFile)(exe,args,{timeout:20000}).then(r=>({status:0,stdout:r.stdout,stderr:r.stderr}),e=>({status:e.code,signal:e.signal,stdout:e.stdout,stderr:e.stderr,message:e.message})).finally(()=>{finished=true;});
 while(!finished){sample();await sleep(250);}
 result.invocation=await invocation;
 assert.equal(result.invocation.status,0);
 // Wait for the existing policy observer to show the active policy names.
 // The exact values and scope are verified from its exported JSON, not OCR.
 await pollUntil(()=>{
  sample();
  const lines=readScreen('native-policy');
  const text=lines.map(l=>l.text).join(' ').replace(/\s+/g,'');
  return text.includes('ExtensionInstallAllowlist')&&text.includes('ExtensionInstallSources');
 },30000,'live policy names after native refresh');
 result.rows=await exportPolicies('policy-after');
 result.readyAtMs=Date.now()-started;
 sample();
 result.newTabs=[...seen];
 result.finalTabs=tabs();
 result.sameProcessAndTabs=sameRoot()&&JSON.stringify(keys(result.originalTabs))===JSON.stringify(keys(result.finalTabs));
 result.qualified=policyConfirmed(result.rows,meta)&&result.sameProcessAndTabs&&seen.size===0&&result.invocation.status===0;
 console.log('MAC_NATIVE_DEFAULT_RESULT',JSON.stringify(result));
 assert.equal(result.qualified,true,'default Edge native refresh must activate exact policies without changing original tabs or process');
}catch(e){result.error=e.message;process.exitCode=1;console.error(e);try{readScreen('failure-desktop');}catch{}}
finally{
 if(child&&child.exitCode===null&&child.signalCode===null){child.kill();await sleep(1000);}
 if(installed)try{cmd('profiles',['remove','-identifier',meta.profile]);}catch(e){result.cleanupError=e.message;process.exitCode=1;}
 await writeFile(join(evidence,'result.json'),JSON.stringify(result,null,2));
 process.exit(process.exitCode??0);
}
