// Library pages bind their reads, cover operations and messages to the same
// lease. When identity changes, discard the complete view before reloading;
// old dialogs, search text, URLs and export callbacks must not survive.
import {ACCOUNT_KEY,ACCOUNT_EPOCH_KEY,sameCredential} from './account-client.mjs';
import {LIBRARY_KEY} from './cloud-library.mjs';
import {libraryStorageKey} from './account-library-storage.mjs';
import {openApplicationLibrary} from './application-library.mjs';
import {createScopedCoverCache} from './scoped-cover-cache.mjs';
import * as rawCache from './cover-cache.mjs';

// Show the first restored page immediately. During a burst, paint the latest
// committed state at most once per interval, even if the stream never pauses.
// A normal edit or reset reads current storage and supersedes queued work.
export function createViewRefresh(refresh){
  let timer,pending=false;
  function paintPage(){
    pending=false;
    timer=setTimeout(()=>{
      timer=undefined;
      if(pending)paintPage();
    },500);
    refresh(false);
  }
  return changes=>{
    if(!changes.libraryReset&&changes[LIBRARY_KEY]?.morePages){
      if(timer===undefined)paintPage();
      else pending=true;
      return;
    }
    clearTimeout(timer);
    timer=undefined;
    pending=false;
    refresh(!!changes.libraryReset);
  };
}

const scopedMessages=new Set(['weblibrary','orna-cloud','orna-pdf-storage']);
export async function createPageLibrary(browser=chrome,{invalidate=()=>{
  document.body.replaceChildren();
  location.reload();
},cache=rawCache,openLibrary=openApplicationLibrary,view=globalThis.window}={}){
  let dead=false;
  const raw=browser.storage.local;
  const lease=await openLibrary(raw);
  const listeners=new Set();
  const emit=(changes,area)=>{if(!dead)for(const fn of listeners)fn(changes,area);};
  const reconcile=()=>{void lease.reconcile?.().catch(()=>assertActive().catch(()=>{}));};
  const visible=()=>{if(view?.document?.visibilityState==='visible')reconcile();};
  const dispose=()=>{
    if(dead)return;
    dead=true;listeners.clear();lease.dispose?.();
    browser.storage.onChanged.removeListener?.(onChanged);
    view?.removeEventListener('focus',reconcile);
    view?.document?.removeEventListener('visibilitychange',visible);
  };
  const discard=()=>{if(!dead){dispose();invalidate();}};
  const onChanged=(changes,area)=>{
    if(area!=='local'||dead)return;
    const account=changes[ACCOUNT_KEY];
    if(changes[ACCOUNT_EPOCH_KEY]||account&&(!sameCredential(account.oldValue,account.newValue)||account.oldValue?.user?.id!==account.newValue?.user?.id)){
      discard();return;
    }
    const prefix=libraryStorageKey(lease.owner,'');
    const relevant=Object.fromEntries(Object.entries(changes).filter(([k])=>k.startsWith(prefix)).map(([k,v])=>[k.slice(prefix.length),v]));
    if(Object.keys(relevant).length)emit(relevant,area);
  };
  browser.storage.onChanged.addListener(onChanged);
  lease.onChanged?.addListener(emit);
  view?.addEventListener('focus',reconcile);
  view?.document?.addEventListener('visibilitychange',visible);
  async function assertActive(){
    if(dead)throw Error('Account library scope changed');
    try{
      await lease.assertActive();
    }catch(error){discard();throw error;}
    if(dead)throw Error('Account library scope changed');
  }
  const send=async message=>{
    await assertActive();
    const result=await browser.runtime.sendMessage(scopedMessages.has(message.namespace)?{...message,accessId:lease.accessId}:message);
    await assertActive();
    return result;
  };
  const events={addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn)};
  const api={...browser,runtime:{...browser.runtime,sendMessage:send},storage:{...browser.storage,local:lease,onChanged:events}};
  try{await assertActive();}catch(error){dispose();throw error;}
  return {api,send,assertActive,signedIn:lease.owner!=='guest',cache:createScopedCoverCache(lease,cache),cacheIdentity:id=>lease.accessId+':'+id,dispose};
}
