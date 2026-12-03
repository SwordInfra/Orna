import {execFileSync} from 'node:child_process';
import {existsSync} from 'node:fs';
import {writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {windowsPolicy,silentRefreshArgs,policyCommandTimeout} from './policy.mjs';
export {verifyAutomaticPolicyRefresh} from './policy.mjs';
const ps=(file,args)=>{
 const {ORNA_CRX_CI_R2_WRITE_TOKEN,...env}=process.env;
 return execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-File',resolve('test/crx-windows',file),...args],{encoding:'utf8',timeout:policyCommandTimeout(file,args),env}).trim();
};
export function executable(kind){
 const relative=kind==='edge'?'Microsoft/Edge/Application/msedge.exe':'Google/Chrome/Application/chrome.exe';
 const paths=[process.env['ProgramFiles(x86)'],process.env.ProgramFiles,process.env.LOCALAPPDATA].filter(Boolean).map(p=>join(p,relative));
 const path=paths.find(existsSync);
 if(!path)throw Error('Branded browser missing: '+kind);
 return path;
}
export async function applyPolicy(meta,evidence){
 const file=join(evidence,'windows-policy.json');
 await writeFile(file,JSON.stringify(windowsPolicy(meta)));
 ps('policy.ps1',['apply',file,evidence]);
}
export function removePolicy(evidence){
 if(existsSync(join(evidence,'registry-created.json')))ps('policy.ps1',['remove',join(evidence,'windows-policy.json'),evidence]);
}
export function consent(pid,title,evidence){return ps('consent.ps1',[String(pid),title,evidence]);}


// Signal the existing isolated browser process, using the same native
// command as the official website authorization. No gpupdate, UI click or restart.
export async function refreshPolicy(evidence,browserExecutable,profileDir){
 if(process.platform!=='win32'||process.env.GITHUB_ACTIONS!=='true'||process.env.RUNNER_OS!=='Windows')throw Error('Disposable Windows CI runner only');
 if(browserExecutable!==executable('edge'))throw Error('Expected branded Edge executable');
 const args=silentRefreshArgs(profileDir);
 const {ORNA_CRX_CI_R2_WRITE_TOKEN,...browserEnv}=process.env;
 const started=Date.now();
 let result;
 try{
  execFileSync(browserExecutable,args,{env:browserEnv,timeout:25000,stdio:'ignore',windowsHide:true});
  result={method:'native-silent-refresh',exitCode:0,elapsedMs:Date.now()-started};
 }catch(e){
  result={method:'native-silent-refresh',exitCode:e.status??null,elapsedMs:Date.now()-started,error:e.code||'launch_failed'};
 }
 await writeFile(join(evidence,'silent-refresh.json'),JSON.stringify(result,null,2));
 if(result.exitCode!==0)throw Error('Windows native silent policy refresh failed');
 return result;
}

export function uninstallConsent(pid,title,evidence){
 return ps('uninstall-consent.ps1',[String(pid),title,evidence]).includes('Native Remove extension clicked');
}
export function unrelatedPolicy(mode,evidence){
 ps('uninstall-policy.ps1',[mode,evidence]);
}
export {extensionDetailsUrl,verifyNativeRemoval,removeFromEdge} from './uninstall.mjs';
