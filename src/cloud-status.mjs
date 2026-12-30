import {ACCOUNT_KEY,storedCredential,credentialScope} from './account-client.mjs';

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
    return credentialScope(storedCredential(c));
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
  async function save(id,status,previous){
    if(!id||await scope()!==id)return snapshot();
    // A repeated page pull may have no new diagnostic state. Still check
    // the live scope above, and never suppress a full sync's final write.
    if(previous&&Object.keys(previous).length===Object.keys(status).length&&
       Object.keys(status).every(key=>Object.hasOwn(previous,key)&&previous[key]===status[key]))return status;
    await storage.set({[CLOUD_STATUS_KEY]:{scope:id,...status}});
    return status;
  }
  function fromResult(result,previous,{refresh=false,targeted=false}={}){
    const {state,mode,lastSyncAt=null}=result;
    const base={state,...(mode?{mode}:{}),lastSyncAt:state==='enabled'?lastSyncAt:null,...(state==='enabled'&&result.consentRequired!==undefined?{consentRequired:result.consentRequired}:{})};
    if(state!=='enabled')return {...base,syncState:'idle'};
    if((refresh||targeted)&&previous.reason==='record_quota_exceeded')return {...base,syncState:'error',reason:previous.reason};
    const retainFailure=(refresh||result.batchSize===0)&&previous.state===state&&previous.mode===mode&&(refresh||previous.lastSyncAt===lastSyncAt)&&['error','offline'].includes(previous.syncState);
    return {...base,syncState:retainFailure?previous.syncState:lastSyncAt?'success':'never'};
  }
  const failed=(previous,error)=>{
    const {reason,...base}=previous;
    const quota=error?.code==='record_quota_exceeded'||reason==='record_quota_exceeded';
    return {...base,syncState:quota?'error':isOffline()?'offline':'error',...(quota?{reason:'record_quota_exceeded'}:{})};
  };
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
      // A foreground page pull is part of opening one book. Persist its
      // outcome, without broadcasting a transient full-sync transition.
      if(!options?.pullOnly)await save(id,{...previous,syncState:'syncing'});
      try{
        const result=await client.sync(options);
        const status=fromResult(result,previous,{targeted:options?.bookIds!==undefined||options?.pullOnly===true});
        return await save(id,status,options?.pullOnly&&status.state==='enabled'?previous:undefined);
      }
      catch(error){
        await save(id,options?.signal?.aborted&&options.signal.reason?.name==='AbortError'?previous:failed(previous,error));
        // Preserve existing retry semantics for automatic callers.
        throw error;
      }
    })().finally(()=>{active=null;});
    return active;
  }
  return {snapshot,status:signal=>refresh('status',signal),refreshSettings:signal=>refresh('refreshSettings',signal),attach:()=>refresh('attach'),sync,isSyncing:()=>Boolean(active)};
}
