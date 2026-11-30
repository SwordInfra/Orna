// Only direct-distribution builds have a pinned manifest key and a local
// version marker. Never consult a network URL or load remote code.
const valid=v=>typeof v==='string'&&/^\d{1,5}(?:\.\d{1,5}){2,3}$/.test(v)&&v.split('.').every(x=>Number(x)<=65535);
function newer(next,current){
  if(!valid(next)||!valid(current))return false;
  const a=next.split('.').map(Number),b=current.split('.').map(Number);
  for(let i=0;i<Math.max(a.length,b.length);i++){
    const diff=(a[i]||0)-(b[i]||0);
    if(diff)return diff>0;
  }
  return false;
}
export function createInstalledUpdateCheck(browser,fetcher=globalThis.fetch){
  let checking=false;
  const stamp='ornaDirectReloadAttempt';
  return async function check(){
    if(checking)return false;
    const manifest=browser.runtime.getManifest?.();
    if(!manifest?.key)return false;
    checking=true;
    try{
      const response=await fetcher(browser.runtime.getURL('installed-version.json'),{cache:'no-store',redirect:'error'});
      if(!response.ok)return false;
      const {version}=await response.json();
      if(!newer(version,manifest.version))return false;
      const attempt=manifest.version+'->'+version;
      if((await browser.storage.local.get(stamp))[stamp]===attempt)return false;
      // Persist before reload; a stale Chromium registration must not loop.
      await browser.storage.local.set({[stamp]:attempt});
      browser.runtime.reload();
      return true;
    }catch{return false;}
    finally{checking=false;}
  };
}
