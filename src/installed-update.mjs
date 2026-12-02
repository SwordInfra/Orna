import {browserKind} from './browser/identity.mjs';
// Only direct-distribution builds have a pinned manifest key and a local
// version marker. Never consult a network URL or load remote code.
const valid=v=>typeof v==='string'&&/^\d{1,5}(?:\.\d{1,5}){2,3}$/.test(v)&&v.split('.').every(x=>Number(x)<=65535);
export function newer(next,current){
  if(!valid(next)||!valid(current))return false;
  const a=next.split('.').map(Number),b=current.split('.').map(Number);
  for(let i=0;i<Math.max(a.length,b.length);i++){
    const diff=(a[i]||0)-(b[i]||0);
    if(diff)return diff>0;
  }
  return false;
}
export function createInstalledUpdateCheck(browser,fetcher=globalThis.fetch,{now=Date.now,browserRecord=async()=>null}={}){
  let checking=false;
  const stamp='ornaDirectReloadAttempt', budget='ornaDirectReloadBudget';
  return async function check(signal){
    if(checking||signal?.aborted)return false;
    const manifest=browser.runtime.getManifest?.();
    if(!manifest?.key)return false;
    checking=true;
    try{
      let version, generation="";
      const receipt=await browserRecord();
      if(receipt){
        version=receipt.release.version;generation=receipt.token;
        if(!newer(version,manifest.version))return false;
      }
      // The native host is optional, direct-distribution only, and reports the actual
      // running version before returning the verified local installation version.
      if(!receipt&&manifest.permissions?.includes('nativeMessaging')){
        try{
          if(['mac','win'].includes((await browser.runtime.getPlatformInfo()).os)){
            const key='ornaNativeActivationProfile';
            let profile=(await browser.storage.local.get(key))[key];
            if(typeof profile!=='string'||!/^[-a-f0-9]{36}$/.test(profile)){
              profile=crypto.randomUUID();await browser.storage.local.set({[key]:profile});
            }
            const response=await browser.runtime.sendNativeMessage('dev.swordlab.orna',{version:manifest.version,browser:browserKind(),profile});
            if(valid(response?.version)){version=response.version;generation=typeof response.generation==="string"?response.generation:"";}
          }
        }catch{/* An older app or missing host must not prevent marker-based activation. */}
      }
      if(!version){
        const response=await fetcher(browser.runtime.getURL('installed-version.json'),{cache:'no-store',redirect:'error'});
        if(!response.ok)return false;
        ({version}=await response.json());
      }
      if(!newer(version,manifest.version))return false;
      const attempt=manifest.version+'->'+version;
      const previous=(await browser.storage.local.get(budget))[budget];
      const same=previous?.attempt===attempt&&(previous.generation||"")===generation;
      const count=same?previous.count:0;
      if(signal?.aborted||count>=3||(same&&now()-previous.at<60000))return false;
      // Persist a bounded retry budget before reload; keep the legacy probe for diagnostics.
      await browser.storage.local.set({[stamp]:attempt,[budget]:{attempt,generation,count:count+1,at:now()}});
      if(signal?.aborted)return false;
      browser.runtime.reload();
      return true;
    }catch{return false;}
    finally{checking=false;}
  };
}
