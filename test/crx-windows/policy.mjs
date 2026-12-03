import {fixtureSpec} from '../crx-acceptance/r2-fixture.mjs';
import {policyConfirmed} from '../crx-acceptance/policy-state.mjs';
export function windowsPolicy(meta){
 const spec=fixtureSpec(meta);
 const sources=[spec.installUrl+'*',spec.url+'*','https://'+spec.r2Account+'.r2.cloudflarestorage.com/swordlab-downloads/'+spec.prefix+'*'];
 if(spec.source!==sources[0]||spec.assetSource!==sources[1]||spec.r2Source!==sources[2])throw Error('Invalid fixture policy sources');
 return {browser:spec.browser,ExtensionInstallSources:sources,ExtensionInstallAllowlist:[spec.id]};
}


// Use the same browser-native silent refresh as the website authorization.
export function silentRefreshArgs(profileDir){
 if(typeof profileDir!=='string'||!(/^[a-z]:[\\/]/i.test(profileDir)||profileDir.startsWith('\\\\')))throw Error('Absolute Windows profile path required');
 return ['--user-data-dir='+profileDir,'--refresh-platform-policy','--no-startup-window'];
}

// Never click Reload policies or restart the browser in this experiment.
export async function verifyAutomaticPolicyRefresh({meta,processId,read,apply,refresh,wait,assertQuiet=()=>{}}){
 const pid=processId();
 if(!Number.isSafeInteger(pid)||pid<=0)throw Error('No live browser process');
 const sameProcess=()=>{if(processId()!==pid)throw Error('browser process changed during automatic policy refresh');assertQuiet();};
 const before=await read();
 sameProcess();
 if(policyConfirmed(before,meta))throw Error('test policy already active before authorization');
 await apply();
 sameProcess();
 await refresh();
 sameProcess();
 await wait(async()=>{
  sameProcess();
  const rows=await read();
  sameProcess();
  return policyConfirmed(rows,meta);
 },60000,'automatic Windows policy refresh did not activate exact policy values');
 sameProcess();
}

// ARM64 hosted desktop enrollment queries can take longer than the registry
// operations or consent probes. Keep a finite, operation-specific budget.
export function policyCommandTimeout(file,args){
 return file==='policy.ps1'&&args[0]==='apply'?120000:25000;
}
