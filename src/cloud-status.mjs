import {ACCOUNT_KEY} from './account-client.mjs';

export const CLOUD_STATUS_KEY='ornaCloudSyncStatusV1';
const idle=(state='unavailable')=>({state,lastSyncAt:null,syncState:'idle'});

// The monitor is diagnostic only: cached state never authorizes a provider
// or alters revision CAS. Scope it to a one-way digest of the current
// credential so a different login cannot see stale status or timestamps.
export function createCloudStatus(browser,client,{isOffline=()=>globalThis.navigator?.onLine===false}={}){
  const storage=browser.storage.local;
  let active=null;
  async function scope(){
    const c=(await storage.get(ACCOUNT_KEY))[ACCOUNT_KEY];
    if(!c||!Number.isFinite(c.expiresAt)||c.expiresAt<=Date.now()||!/^[A-Za-z0-9_-]{43}$/.test(c.token||''))return null;
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(c.token));
    return btoa(String.fromCharCode(...new Uint8Array(digest)));
  }
  async function cached(id){
    if(!id)return idle('signed-out');
    const item=(await storage.get(CLOUD_STATUS_KEY))[CLOUD_STATUS_KEY];
    if(item?.scope!==id)return idle();
    const {scope:_,...status}=item;
    if(status.syncState==='syncing'&&!active)return {...status,syncState:'error'};
    return status;
  }
  async function snapshot(){return cached(await scope());}
  async function save(id,status){
    if(!id||await scope()!==id)return snapshot();
    await storage.set({[CLOUD_STATUS_KEY]:{scope:id,...status}});
    return status;
  }
  function fromResult(result,previous,{refresh=false}={}){
    const {state,mode,lastSyncAt=null}=result;
    const base={state,...(mode?{mode}:{}),lastSyncAt:state==='enabled'?lastSyncAt:null,...(state==='enabled'&&result.consentRequired!==undefined?{consentRequired:result.consentRequired}:{})};
    if(state!=='enabled')return {...base,syncState:'idle'};
    const retainFailure=(refresh||result.batchSize===0)&&previous.state===state&&previous.mode===mode&&(refresh||previous.lastSyncAt===lastSyncAt)&&['error','offline'].includes(previous.syncState);
    return {...base,syncState:retainFailure?previous.syncState:lastSyncAt?'success':'never'};
  }
  const failed=previous=>({...previous,syncState:isOffline()?'offline':'error'});
  async function refresh(method,signal){
    if(active)return snapshot();
    const id=await scope();
    if(!id)return idle('signed-out');
    const previous=await cached(id);
    try{return await save(id,fromResult(await client[method](signal),previous,{refresh:true}));}
    catch{if(signal?.aborted&&signal.reason?.name==='AbortError')return save(id,previous);return save(id,failed(previous));}
  }
  function sync(options){
    if(active)return active;
    active=(async()=>{
      const id=await scope();
      if(!id)return idle('signed-out');
      const previous=await cached(id);
      await save(id,{...previous,syncState:'syncing'});
      try{return await save(id,fromResult(await client.sync(options),previous));}
      catch(error){
        await save(id,options?.signal?.aborted&&options.signal.reason?.name==='AbortError'?previous:failed(previous));
        // Preserve existing retry semantics for automatic callers.
        throw error;
      }
    })().finally(()=>{active=null;});
    return active;
  }
  return {snapshot,status:signal=>refresh('status',signal),refreshSettings:signal=>refresh('refreshSettings',signal),attach:()=>refresh('attach'),sync,isSyncing:()=>Boolean(active)};
}
