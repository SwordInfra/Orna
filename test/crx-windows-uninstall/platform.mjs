import {execFileSync} from 'node:child_process';
import {resolve} from 'node:path';
export {executable,applyPolicy,removePolicy,consent,refreshPolicy} from '../crx-windows/platform.mjs';
export {extensionDetailsUrl,verifyNativeRemoval,removeFromEdge} from './uninstall.mjs';
const ps=(file,args)=>{
 const {ORNA_CRX_CI_R2_WRITE_TOKEN,...env}=process.env;
 return execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-File',resolve('test/crx-windows-uninstall',file),...args],{encoding:'utf8',timeout:25000,env}).trim();
};
export function uninstallConsent(pid,title,evidence){
 return ps('uninstall-consent.ps1',[String(pid),title,evidence]).includes('Native Remove extension clicked');
}
export function unrelatedPolicy(mode,evidence){
 ps('uninstall-policy.ps1',[mode,evidence]);
}
