import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {spawn,execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {openSync,closeSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {readPolicyRows,policyConfirmed} from '../crx-acceptance/policy-state.mjs';
import {screenAction} from '../crx-acceptance/profile-ui.mjs';
import {pollUntil,within} from '../crx-acceptance/deadline.mjs';
assert.equal(process.platform,'darwin');
assert.equal(process.env.GITHUB_ACTIONS,'true');
const root=resolve(process.argv[2]),mode=process.argv[3],evidence=join(root,'evidence');
assert.ok(['passive','native'].includes(mode));
await mkdir(evidence,{recursive:true});
const meta=JSON.parse(await readFile(join(root,'metadata.json'),'utf8'));
const executable='/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge';
const profileDir=join(root,'browser');
const cmd=(bin,args)=>execFileSync(bin,args,{encoding:'utf8',timeout:15000}).trim();
const enrollment=cmd('profiles',['status','-type','enrollment']);
assert.match(enrollment,/MDM enrollment:\s*No/i);
assert.match(enrollment,/Enrolled via DEP:\s*No/i);
assert.ok(!cmd('profiles',['list','-type','configuration']).includes(meta.profile));
const result={mode,profileInstalled:false,qualified:false};
let child,browser,observer,installed=false;
try{
 await mkdir(profileDir,{recursive:true});
 const log=openSync(join(evidence,'browser.log'),'a');
 try{child=spawn(executable,['--user-data-dir='+profileDir,'--remote-debugging-port=0','--no-first-run','--no-default-browser-check','--enable-logging=stderr','about:blank'],{stdio:['ignore',log,log]});}
 finally{closeSync(log);}
 const port=await pollUntil(async()=>{
  assert.equal(child.exitCode,null);
  const port=Number((await readFile(join(profileDir,'DevToolsActivePort'),'utf8')).split('\n')[0]);
  return (await fetch('http://127.0.0.1:'+port+'/json/version',{signal:AbortSignal.timeout(1000)})).ok&&port;
 },30000,'Edge ready');
 browser=await chromium.connectOverCDP('http://127.0.0.1:'+port,{noDefaults:true});
 const ctx=browser.contexts()[0],policy=await ctx.newPage();
 await policy.goto('edge://policy/');
 await policy.getByRole('button',{name:/reload policies/i}).waitFor({timeout:15000});
 const read=()=>policy.evaluate(readPolicyRows);
 result.before=await read();
 assert.equal(policyConfirmed(result.before,meta),false);
 const install=await ctx.newPage();
 await install.goto('about:blank');
 await install.bringToFront();
 const pid=child.pid,originalPages=new Set(ctx.pages());
 observer=await browser.newBrowserCDPSession();
 await observer.send('Target.setDiscoverTargets',{discover:true});
 const originalTargets=new Set((await observer.send('Target.getTargets')).targetInfos.map(t=>t.targetId));
 const newTargets=[],newPages=[];
 observer.on('Target.targetCreated',({targetInfo:t})=>{if(t.type==='page'&&!originalTargets.has(t.targetId))newTargets.push({id:t.targetId,url:t.url});});
 ctx.on('page',p=>newPages.push(p.url()));
 result.edgeVersion=browser.version();
 result.pid=pid;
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
 result.afterProfile=await read();
 result.alreadyActive=policyConfirmed(result.afterProfile,meta);
 if(mode==='native'&&!result.alreadyActive){
  try{
   const r=await promisify(execFile)(executable,['--user-data-dir='+profileDir,'--refresh-platform-policy','--no-startup-window'],{timeout:20000});
   result.invocation={status:0,stdout:r.stdout,stderr:r.stderr};
  }catch(e){result.invocation={status:e.code,signal:e.signal,stdout:e.stdout,stderr:e.stderr,message:e.message};}
 }
 // Never click Reload Policies or reload the observer page during this probe.
 const end=Date.now()+30000;
 let rows;
 do{
  rows=await read();
  if(policyConfirmed(rows,meta)){result.readyAtMs=Date.now()-started;break;}
  await sleep(500);
 }while(Date.now()<end);
 await sleep(2000);
 result.rows=await read();
 result.newTargets=newTargets;result.newPages=newPages;
 result.sameProcessAndTabs=child.exitCode===null&&child.signalCode===null&&child.pid===pid&&ctx.pages().length===originalPages.size&&[...originalPages].every(p=>!p.isClosed());
 result.qualified=policyConfirmed(result.rows,meta)&&result.sameProcessAndTabs&&newTargets.length===0&&newPages.length===0&&(!result.invocation||result.invocation.status===0);
 await policy.screenshot({path:join(evidence,'policy.png')}).catch(()=>{});
 console.log('MAC_POLICY_REFRESH_RESULT',JSON.stringify(result));
 // A negative result is experimental evidence, not approval.
}catch(e){result.error=e.message;process.exitCode=1;console.error(e);}
finally{
 if(observer)await observer.detach().catch(()=>{});
 if(browser)try{const c=await browser.newBrowserCDPSession();await within(()=>c.send('Browser.close'),5000,'browser close');}catch{}
 if(browser)await browser.close().catch(()=>{});
 if(child&&child.exitCode===null&&child.signalCode===null){child.kill();await sleep(1000);}
 if(installed)try{cmd('profiles',['remove','-identifier',meta.profile]);}catch(e){result.cleanupError=e.message;process.exitCode=1;}
 await writeFile(join(evidence,'result.json'),JSON.stringify(result,null,2));
 process.exit(process.exitCode??0);
}
