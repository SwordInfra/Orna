// Library pages bind their reads, cover operations and messages to the same
// lease. When identity changes, discard the complete view before reloading;
// old dialogs, search text, URLs and export callbacks must not survive.
import {ACCOUNT_KEY,ACCOUNT_EPOCH_KEY,sameCredential} from './account-client.mjs';
import {LIBRARY_LAYOUT_KEY,openAccountLibrary,libraryStorageKey} from './account-library-storage.mjs';
import {createScopedCoverCache} from './scoped-cover-cache.mjs';
import * as rawCache from './cover-cache.mjs';

const scopedMessages=new Set(['weblibrary','orna-cloud','orna-pdf-storage','orna-legacy-recovery']);
export async function createPageLibrary(browser=chrome,{invalidate=()=>{
  document.body.replaceChildren();
  location.reload();
},cache=rawCache}={}){
  let dead=false;
  const raw=browser.storage.local;
  const marker=(await raw.get(LIBRARY_LAYOUT_KEY))[LIBRARY_LAYOUT_KEY];
  const lease=marker?await openAccountLibrary(raw):null;
  const listeners=new Set();
  const discard=()=>{if(!dead){dead=true;invalidate();}};
  const onChanged=(changes,area)=>{
    if(area!=='local'||dead)return;
    const account=changes[ACCOUNT_KEY];
    if(changes[LIBRARY_LAYOUT_KEY]&&!lease||lease&&(changes[ACCOUNT_EPOCH_KEY]||account&&(!sameCredential(account.oldValue,account.newValue)||account.oldValue?.user?.id!==account.newValue?.user?.id))){
      discard();return;
    }
    let relevant=changes;
    if(lease){
      const prefix=libraryStorageKey(lease.owner,'');
      relevant=Object.fromEntries(Object.entries(changes).filter(([k])=>k.startsWith(prefix)).map(([k,v])=>[k.slice(prefix.length),v]));
    }
    if(Object.keys(relevant).length)for(const fn of listeners)fn(relevant,area);
  };
  browser.storage.onChanged.addListener(onChanged);
  async function assertActive(){
    if(dead)throw Error('Account library scope changed');
    try{
      if(lease)await lease.assertActive();
      else if((await raw.get(LIBRARY_LAYOUT_KEY))[LIBRARY_LAYOUT_KEY])throw Error('Account library scope changed');
    }catch(error){discard();throw error;}
    if(dead)throw Error('Account library scope changed');
  }
  const send=async message=>{
    await assertActive();
    const result=await browser.runtime.sendMessage(lease&&scopedMessages.has(message.namespace)?{...message,accessId:lease.accessId}:message);
    await assertActive();
    return result;
  };
  const events={addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn)};
  const api={...browser,runtime:{...browser.runtime,sendMessage:send},storage:{...browser.storage,local:lease||raw,onChanged:events}};
  try{await assertActive();}catch(error){browser.storage.onChanged.removeListener?.(onChanged);throw error;}
  return {api,send,assertActive,scoped:Boolean(lease),cache:lease?createScopedCoverCache(lease,cache):cache,cacheIdentity:id=>lease?lease.accessId+':'+id:id,dispose:()=>{dead=true;browser.storage.onChanged.removeListener?.(onChanged);}};
}
