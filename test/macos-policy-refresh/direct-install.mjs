import {policyConfirmed} from '../crx-acceptance/policy-state.mjs';
import {clickInstallLink} from '../crx-acceptance/views.mjs';
import {PASSIVE_BUDGET_MS} from './passive.mjs';
import {readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {within} from '../crx-acceptance/deadline.mjs';

const timely=ms=>Number.isFinite(ms)&&ms>=0&&ms<=PASSIVE_BUDGET_MS;
export function directInstallQualified(result,meta){
 return result.https===true&&result.clicked===true&&timely(result.clickAfterProfileMs)&&
  timely(result.consentAtMs)&&result.runtime?.id===meta.id&&result.runtime?.version===meta.versions[0]&&
  result.sameProcessAndTabs===true&&result.invocation===undefined&&policyConfirmed(result.rows||[],meta);
}

// Only inspect runtime after the native installer has created its directory.
// This avoids changing the focused tab while the normal consent UI is open.
async function installedRuntime(ctx,profileDir,meta){
 const dirs=await readdir(join(profileDir,'Default','Extensions',meta.id)).catch(()=>[]);
 if(!dirs.some(v=>v===meta.versions[0]||v.startsWith(meta.versions[0]+'_')))return null;
 const page=await ctx.newPage();
 try{
  await page.goto('chrome-extension://'+meta.id+'/status.html',{timeout:5000,waitUntil:'domcontentloaded'});
  return await page.evaluate(()=>({id:chrome.runtime.id,version:chrome.runtime.getManifest().version}));
 }finally{await page.close();}
}
export async function probeDirectInstall({ctx,install,meta,profileDir,started,read,consent,isOriginal,https}){
 const result={https,clicked:false,qualified:false};
 result.before=await read();
 await install.bringToFront();
 result.clickAfterProfileMs=Date.now()-started;
 const clickStart=Date.now();
 await clickInstallLink(install,meta.installUrl);
 result.clicked=true;
 // The user's additional interaction is the ordinary Add extension prompt.
 // Allow CI time for runtime verification but require prompt within 10 seconds.
 const end=clickStart+30000;
 do{
  if(!isOriginal())break;
  try{
   const runtime=await within(()=>installedRuntime(ctx,profileDir,meta),7000,'read installed runtime');
   if(runtime){result.runtime=runtime;break;}
  }catch(e){result.runtimeError=e.message;}
  if(result.consentAtMs===undefined){
   try{
    if(await consent()){result.consentAtMs=Date.now()-clickStart;}
   }catch(e){result.consentError=e.message;}
   if(Date.now()-clickStart>PASSIVE_BUDGET_MS&&result.consentAtMs===undefined)break;
  }
  await sleep(350);
 }while(Date.now()<end);
 result.rows=await read();
 result.sameProcessAndTabs=isOriginal();
 result.qualified=directInstallQualified(result,meta);
 result.elapsedMs=Date.now()-clickStart;
 return result;
}
