// Disposable Windows acceptance runner only. No production policy changes.
import {existsSync} from 'node:fs';
import {writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {join,resolve} from 'node:path';
import assert from 'node:assert/strict';
export function registryPlan(meta){
 const match=/^https:\/\/assets\.swordlab\.dev\/orna\/crx-ci\/([a-f0-9]{32})\/$/.exec(meta.url);
 if(meta.browser!=='edge'||!match||!/^[a-p]{32}$/.test(meta.id)||!/^[a-f0-9]{32}$/.test(meta.r2Account))throw Error('Invalid Windows CI identity');
 const source='https://swordlab.dev/products/orna/download/ci/'+match[1]+'/*';
 const assetSource=meta.url+'*';
 const r2Source='https://'+meta.r2Account+'.r2.cloudflarestorage.com/swordlab-downloads/orna/crx-ci/'+match[1]+'/*';
 if(meta.installUrl+'*'!==source||meta.source!==source||meta.assetSource!==assetSource||meta.r2Source!==r2Source)throw Error('Invalid Windows CI sources');
 return {ExtensionInstallSources:[source,assetSource,r2Source],ExtensionInstallAllowlist:[meta.id]};
}
function ps(script,args){
 const {ORNA_CRX_CI_R2_WRITE_TOKEN,CLOUDFLARE_API_TOKEN,...env}=process.env;
 return execFileSync('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-File',resolve('test/crx-windows-acceptance/'+script),...args],{encoding:'utf8',timeout:30000,windowsHide:true,env}).trim();
}
export function edgeExecutable(){
 for(const root of [process.env['ProgramFiles(x86)'],process.env.ProgramFiles,process.env.LOCALAPPDATA]){
  if(!root)continue;
  const file=join(root,'Microsoft','Edge','Application','msedge.exe');
  if(existsSync(file))return file;
 }
 throw Error('Actual installed Microsoft Edge not found');
}
export async function setupPolicy(root,meta){
 assert.equal(process.platform,'win32');
 assert.equal(process.env.GITHUB_ACTIONS,'true');
 assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted');
 await writeFile(join(root,'registry-plan.json'),JSON.stringify(registryPlan(meta)));
 return ps('policy.ps1',['-Mode','apply','-Root',root]);
}
export function removePolicy(root){return ps('policy.ps1',['-Mode','cleanup','-Root',root]);}
export function inspectUI(root,title,pid,mode,name='native-ui'){
 return ps('ui.ps1',['-Root',root,'-Title',title,'-BrowserPid',String(pid||0),'-Mode',mode,'-Name',name]);
}
