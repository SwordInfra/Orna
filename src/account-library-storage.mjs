// Library data is stored under a stable account (not access-token) namespace.
// A handle is bound to an authentication session, so it cannot follow a new
// account when an asynchronous operation resumes. This is application-level
// isolation, not encryption of the browser profile.
import {ACCOUNT_KEY,ACCOUNT_EPOCH_KEY,storedCredential,credentialIdentity} from './account-client.mjs';
import {isActivityKey,isLocalActivityDay,ACTIVITY_PREFIX} from './reading-activity.mjs';
import {BOOK_INDEX,BOOK_PREFIX} from './record-store.mjs';

export const LIBRARY_LAYOUT_KEY='ornaAccountLibraryLayoutV1';
export const LIBRARY_NAMESPACE_PREFIX='ornaLibrary:';
const VERSION=1;
const accountOwner=id=>'account:'+id;
const fields=new Set([BOOK_INDEX,'shelves','coverStatuses','ornaCloudLibraryV1','ornaCloudProgressV1','ornaPdfStorageV1','ornaCloudSyncStatusV1']);
export const isLibraryStorageKey=key=>typeof key==='string'&&(fields.has(key)||key.startsWith(BOOK_PREFIX)||isActivityKey(key));
export const libraryStorageKey=(owner,key)=>LIBRARY_NAMESPACE_PREFIX+encodeURIComponent(owner)+':'+key;
const libraryKeys=data=>Object.keys(data).filter(isLibraryStorageKey);
const validUserId=id=>typeof id==='string'&&id.length>0;
const own=(obj,key)=>Object.hasOwn(obj,key);

function currentIdentity(value,epoch){
  const c=storedCredential(value);
  if(!c)return {owner:'guest',session:epoch||'guest'};
  if(!validUserId(c.user?.id))throw Error('Account identity not yet verified');
  return {owner:accountOwner(c.user.id),session:epoch||credentialIdentity(c)};
}
const initializing=new WeakMap();
// Only the worker may initialize this layout, before opening any handle.
// Copy all existing library keys and the layout marker in one durable set.
// Cleanup is idempotent and follows commit; old root keys are never imported
// again after the marker exists, even if cleanup was interrupted.
export function initializeAccountLibraries(raw){
  if(initializing.has(raw))return initializing.get(raw);
  const work=(async()=>{
    if(typeof raw.getKeys==='function'){
      const {[LIBRARY_LAYOUT_KEY]:marker}=await raw.get(LIBRARY_LAYOUT_KEY);
      if(marker!==undefined){
        if(marker?.version!==VERSION)throw Error('Unsupported account library layout');
        // The migration is already committed. Only legacy root keys can
        // need cleanup; no account payload needs to be materialized.
        const oldKeys=(await raw.getKeys()).filter(isLibraryStorageKey);
        if(oldKeys.length)await raw.remove(oldKeys);
        return marker;
      }
    }
    let data=await raw.get(null);
    const marker=data[LIBRARY_LAYOUT_KEY];
    if(marker!==undefined&&marker?.version!==VERSION)throw Error('Unsupported account library layout');
    if(!marker){
      const keys=libraryKeys(data);
      // V1 was a shared namespace even after logout. A signed-in user or
      // cached cloud user ID is a hint, not proof that every legacy record
      // belongs to that account. Preserve all bytes in a locked partition.
      const owner='quarantine';
      const patch={[LIBRARY_LAYOUT_KEY]:{version:VERSION,legacyOwner:keys.length?owner:null}};
      for(const key of keys){
        const target=libraryStorageKey(owner,key);
        if(own(data,target))throw Error('Conflicting account library migration');
        patch[target]=data[key];
      }
      await raw.set(patch);
      data=await raw.get(null);
      if(data[LIBRARY_LAYOUT_KEY]?.version!==VERSION)throw Error('Account library migration not committed');
      for(const key of keys)if(!own(data,libraryStorageKey(owner,key)))throw Error('Account library migration incomplete');
    }
    const oldKeys=libraryKeys(data);
    if(oldKeys.length)await raw.remove(oldKeys);
    return data[LIBRARY_LAYOUT_KEY];
  })().finally(()=>initializing.delete(raw));
  initializing.set(raw,work);
  return work;
}

export async function openAccountLibrary(raw){
  const state=await raw.get([ACCOUNT_KEY,ACCOUNT_EPOCH_KEY,LIBRARY_LAYOUT_KEY]);
  if(state[LIBRARY_LAYOUT_KEY]?.version!==VERSION)throw Error('Account library layout not initialized');
  const identity=currentIdentity(state[ACCOUNT_KEY],state[ACCOUNT_EPOCH_KEY]);
  // Expose only a one-way access ID to message senders, never the underlying
  // credential used by an old installation without an epoch.
  const accessId=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([identity.owner,identity.session])))),b=>b.toString(16).padStart(2,'0')).join('');
  const readActiveAccount=async()=>{
    const state=await raw.get([ACCOUNT_KEY,ACCOUNT_EPOCH_KEY]);
    const current=currentIdentity(state[ACCOUNT_KEY],state[ACCOUNT_EPOCH_KEY]);
    if(current.owner!==identity.owner||current.session!==identity.session)throw Error('Account library scope changed');
    return state[ACCOUNT_KEY];
  };
  const assertActive=async()=>{await readActiveAccount();};
  const keysFor=keys=>{
    const list=Array.isArray(keys)?keys:[keys];
    if(!list.every(isLibraryStorageKey))throw Error('Invalid account library key');
    return list;
  };
  const scoped=key=>libraryStorageKey(identity.owner,key);
  return {
    owner:identity.owner,accessId,
    assertActive,readActiveAccount,
    async activityKeys(){
      await assertActive();
      const prefix=scoped('');
      const keys=typeof raw.getKeys==='function'?await raw.getKeys():Object.keys(await raw.get(null));
      await assertActive();
      return keys.filter(k=>k.startsWith(prefix)).map(k=>k.slice(prefix.length)).filter(isActivityKey);
    },
    async activityDays(){
      await assertActive();
      const prefix=scoped(''),keys=(typeof raw.getKeys==='function'?await raw.getKeys():Object.keys(await raw.get(null))).filter(key=>key.startsWith(prefix)&&isLocalActivityDay(key.slice(prefix.length)));
      const values=keys.length?await raw.get(keys):{};
      await assertActive();
      return Object.fromEntries(keys.filter(key=>values[key]?.seconds>0).map(key=>[key.slice(prefix.length+ACTIVITY_PREFIX.length),values[key].seconds]));
    },
    async get(keys){
      const list=keysFor(keys);
      await assertActive();
      const result=await raw.get(list.map(scoped));
      await assertActive();
      return Object.fromEntries(list.filter(key=>own(result,scoped(key))).map(key=>[key,result[scoped(key)]]));
    },
    async set(patch){
      const keys=keysFor(Object.keys(patch));
      await assertActive();
      await raw.set(Object.fromEntries(keys.map(key=>[scoped(key),patch[key]])));
      await assertActive();
    },
    async remove(keys){
      const list=keysFor(keys);
      await assertActive();
      await raw.remove(list.map(scoped));
      await assertActive();
    }
  };
}

// Cover cache keys use a separately encoded stable owner and record ID,
// never the credential or a raw record ID from a different library.
export const accountCoverKey=(owner,bookId)=>JSON.stringify([owner,bookId]);
