// Build a single set of account-bound domain services per authentication
// epoch. No asynchronous operation may follow the active account into a
// different namespace, even when the same record ID exists in both.
import {ACCOUNT_KEY,ACCOUNT_EPOCH_KEY,sameCredential,cloudCredential} from './account-client.mjs';
import {isLibraryStorageKey} from './account-library-storage.mjs';
import {openApplicationLibrary} from './application-library.mjs';
import {createAnnotationStore} from './annotation-store.mjs';
import {createRecordStore} from './record-store.mjs';
import {createCloudLibrary} from './cloud-library.mjs';
import {createCloudReadingActivity} from './cloud-reading-activity.mjs';
import {CLOUD_KEY,resetHeaders} from './reading-reset.mjs';
import {createCloudProgress} from './cloud-progress.mjs';
import {createCloudStatus} from './cloud-status.mjs';
import {createPdfStorage} from './cloud-pdf-storage.mjs';
import {createCloudPdfMetadata} from './cloud-pdf-metadata.mjs';
import * as rawCache from './cover-cache.mjs';
import {createScopedCoverCache} from './scoped-cover-cache.mjs';

export function createLibraryServices(browser,{fetcher=fetch,authorizedFetch=(url,opts)=>fetcher(url,opts),cache=rawCache,onSettingsInvalidated=()=>{},onLocalEnabled=()=>{},onMissingCount=()=>{},isOffline}={}){
  const storage=browser.storage.local;
  const records=createRecordStore(storage),cloudLibrary=createCloudLibrary(storage);
  const pdfStorage=createPdfStorage(browser,fetcher,{authorizedFetch,onSettingsInvalidated,onLocalEnabled});
  const pdfMetadata=createCloudPdfMetadata(browser,fetcher,{authorizedFetch,cache,getScope:()=>pdfStorage.sessionScope(),onMissingCount});
  const cloudProgress=createCloudStatus(browser,createCloudProgress(browser,fetcher,{authorizedFetch,cache,library:cloudLibrary,pdfStorage,pdfMetadata,onSettingsInvalidated}),{isOffline});
  const activityCredential=async()=>{
    const c=cloudCredential((await storage.get(ACCOUNT_KEY))[ACCOUNT_KEY]);
    return c?.user?.id?c:null;
  };
  const cloudReadingActivity=createCloudReadingActivity(storage,{enabled:activityCredential,request:async(body,signal)=>{
    const c=await activityCredential();
    if(!c)throw Error('Reading activity cloud sync disabled');
    const cfg=(await storage.get(CLOUD_KEY))[CLOUD_KEY];
    if(cfg&&(cfg.userId!==c.user.id||cfg.readingReset?.clearing))throw Error('Reading activity awaiting settings');
    const response=await authorizedFetch('https://swordlab.dev/api/orna/v1/reading-activity/sync',{
      method:'POST',headers:{...resetHeaders(cfg?.readingReset?.version),Authorization:'Bearer '+c.token,'Content-Type':'application/json'},
      body:JSON.stringify(body),credentials:'omit',cache:'no-store',redirect:'error',
      signal:signal?AbortSignal.any([signal,AbortSignal.timeout(10000)]):AbortSignal.timeout(10000)
    },c);
    if(response.status===409)onSettingsInvalidated();
    return response;
  }});
  return {storage,records,cloudLibrary,pdfStorage,pdfMetadata,cloudProgress,cloudReadingActivity,cache};
}

export async function createAccountLibraryServices(browser,accountClient,{fetcher=fetch,cache=rawCache,openLibrary=openApplicationLibrary,...options}={}){
  const raw=browser.storage.local;
  const lease=await openLibrary(raw);
  const controller=new AbortController();
  const reason=()=>new DOMException('Account library scope changed','AbortError');
  function invalidate(){controller.abort(reason());}
  function onChanged(changes,area){
    if(area!=='local')return;
    if(changes[ACCOUNT_EPOCH_KEY]&&changes[ACCOUNT_EPOCH_KEY].oldValue!==changes[ACCOUNT_EPOCH_KEY].newValue){invalidate();return;}
    // Renewal retains the identity; logout/re-login and account changes
    // invalidate. Also cover legacy identity verification and revocation.
    const change=changes[ACCOUNT_KEY];
    if(change&&(!sameCredential(change.oldValue,change.newValue)||change.oldValue?.user?.id!==change.newValue?.user?.id))invalidate();
  }
  browser.storage.onChanged?.addListener(onChanged);
  const dispose=()=>{
    invalidate();
    lease.dispose?.();
    browser.storage.onChanged?.removeListener?.(onChanged);
  };
  const assertActive=async()=>{
    controller.signal.throwIfAborted();
    await lease.assertActive();
    controller.signal.throwIfAborted();
  };
  // These are browser/profile preferences, not account library contents.
  const deviceKeys=new Set(['welcomeIntroduced','welcomeAuthorizationPending','coverAuthorizationIntroSeen']);
  const annotationStore=createAnnotationStore(lease.owner);
  const storage={
    async removeAnnotations(ids){await assertActive();await annotationStore.remove(ids);await assertActive();},
    async activityKeys(){await assertActive();const keys=await lease.activityKeys();await assertActive();return keys;},
    async activityDays(){await assertActive();const days=await lease.activityDays();await assertActive();return days;},
    async get(keys){
      const list=Array.isArray(keys)?keys:[keys];
      if(!list.every(key=>isLibraryStorageKey(key)||deviceKeys.has(key)||key===ACCOUNT_KEY))throw Error('Invalid account library key');
      const scoped=list.filter(isLibraryStorageKey);
      const global=list.filter(key=>key===ACCOUNT_KEY||deviceKeys.has(key));
      // The final epoch check can also supply the credential, including
      // for reads of the current book or sync state. Guard both sides
      // whenever we read library data.
      const withAccount=global.length===1&&global[0]===ACCOUNT_KEY&&lease.readActiveAccount;
      if(scoped.length||!withAccount)await assertActive();
      const values=scoped.length?await lease.get(scoped):{};
      if(withAccount){
        controller.signal.throwIfAborted();
        const account=await lease.readActiveAccount();
        controller.signal.throwIfAborted();
        if(account!==undefined)values[ACCOUNT_KEY]=account;
        return values;
      }
      if(global.length)Object.assign(values,await raw.get(global));
      await assertActive();
      return values;
    },
    async set(patch,sync){
      const keys=Object.keys(patch);
      if(!keys.every(key=>isLibraryStorageKey(key)||deviceKeys.has(key)))throw Error('Invalid account library key');
      await assertActive();
      // Library mutations are committed together; device-only preferences do
      // not share a mutation with account data.
      const local=keys.filter(isLibraryStorageKey),device=keys.filter(key=>deviceKeys.has(key));
      if(local.length&&device.length)throw Error('Mixed device and library write');
      if(sync!==undefined&&(!local.length||!lease.catalogCheckpoint))throw Error('Invalid catalog sync write');
      const revision=local.length?await lease.set(patch,sync):undefined;
      if(device.length)await raw.set(patch);
      await assertActive();
      return revision;
    },
    async remove(keys){await assertActive();await lease.remove(keys);await assertActive();}
  };
  for(const method of ['findTracked','enroll','readSnapshot','catalogCheckpoint','commitCatalogPage']){
    if(typeof lease[method]!=='function')continue;
    storage[method]=async(...args)=>{
      // Requests mixing profile preferences and library keys use get().
      if(method==='readSnapshot'&&!args[0].every(isLibraryStorageKey))return;
      await assertActive();
      const result=await lease[method](...args);
      await assertActive();
      return result;
    };
  }
  // Supply a narrow storage facade to the existing domain services. The
  // account client still owns its own unscoped credential storage.
  const session=browser.storage.session?{
    async get(keys){
      const list=Array.isArray(keys)?keys:[keys];
      if(!list.every(key=>key==='readingSample'))throw Error('Invalid session library key');
      const scoped=key=>'ornaLibrarySession:'+lease.accessId+':'+key;
      await assertActive();
      const values=await browser.storage.session.get(list.map(scoped));
      await assertActive();
      return Object.fromEntries(list.filter(key=>Object.hasOwn(values,scoped(key))).map(key=>[key,values[scoped(key)]]));
    },
    async set(patch){
      const keys=Object.keys(patch);
      if(!keys.every(key=>key==='readingSample'))throw Error('Invalid session library key');
      await assertActive();
      await browser.storage.session.set(Object.fromEntries(keys.map(key=>['ornaLibrarySession:'+lease.accessId+':'+key,patch[key]])));
      await assertActive();
    }
  }:undefined;
  const scopedBrowser={...browser,storage:{...browser.storage,local:storage,session}};
  const bindFetch=fn=>async(url,opts={},...rest)=>{
    await assertActive();
    const signal=opts.signal?AbortSignal.any([opts.signal,controller.signal]):controller.signal;
    signal.throwIfAborted();
    const response=await fn(url,{...opts,signal},...rest);
    await assertActive();
    signal.throwIfAborted();
    return response;
  };
  try{
    await assertActive();
    const services=createLibraryServices(scopedBrowser,{...options,fetcher:bindFetch(fetcher),authorizedFetch:bindFetch(accountClient.authorizedFetch),cache:createScopedCoverCache({owner:lease.owner,assertActive},cache)});
    return {...services,annotationStore,authorizedFetch:bindFetch(accountClient.authorizedFetch),browser:scopedBrowser,lease,assertActive,signal:controller.signal,dispose};
  }catch(error){dispose();throw error;}
}
