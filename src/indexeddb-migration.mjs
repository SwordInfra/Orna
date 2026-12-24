// Worker-only, per-owner migration from the legacy scoped storage layout.
// Do not call until all legacy writers are quiesced and kept blocked until
// the durable IndexedDB cutover is observed. This module does not activate it.
import {createIndexedLibraryMigration} from './indexeddb-library.mjs';
import {libraryStorageKey,isLibraryStorageKey} from './account-library-storage.mjs';
import {BOOK_INDEX,BOOK_PREFIX,bookKey} from './record-store.mjs';
import {validateV1} from './data-schema.mjs';

const canonical=value=>{
  if(value===null||typeof value==='boolean'||typeof value==='string'||Number.isFinite(value))return JSON.stringify(value);
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
  if(value&&Object.getPrototypeOf(value)===Object.prototype)
    return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}';
  throw Error('Invalid legacy JSON value');
};
async function manifestOf(snapshot){
  const encoder=new TextEncoder();
  return Object.fromEntries(await Promise.all(Object.keys(snapshot).sort().map(async key=>{
    const digest=await crypto.subtle.digest('SHA-256',encoder.encode(canonical(snapshot[key])));
    return [key,Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')];
  })));
}
function verifyManifest(actual,expected,{partial=false}={}){
  if((!partial&&Object.keys(actual).length!==Object.keys(expected).length)||
    Object.entries(actual).some(([key,hash])=>!Object.hasOwn(expected,key)||hash!==expected[key]))
    throw Error('Legacy source changed during migration');
}
const inFlight=new WeakMap();
export function migrateAccountLibrary(db,raw,lease,{keyRange=globalThis.IDBKeyRange,assertExclusive}={}){
  if(typeof assertExclusive!=='function')return Promise.reject(Error('Exclusive migration barrier required'));
  const owner=lease?.owner;
  if(owner!=='guest'&&!(typeof owner==='string'&&owner.startsWith('account:')&&owner.length>8))
    return Promise.reject(Error('Invalid migration owner'));
  let owners=inFlight.get(db);
  if(!owners){owners=new Map();inFlight.set(db,owners);}
  // Do not attach another lease to a running migration.
  if(owners.has(owner))return Promise.reject(Error('Migration already running for owner'));
  const prefix=libraryStorageKey(owner,'');
  const work=run().finally(()=>owners.delete(owner));
  owners.set(owner,work);
  return work;

  async function checkpoint(){
    await assertExclusive();
    await lease.assertActive();
  }
  async function readSource(){
    await lease.assertActive();
    const keys=(typeof raw.getKeys==='function'?await raw.getKeys():Object.keys(await raw.get(null)))
      .filter(key=>key.startsWith(prefix)&&isLibraryStorageKey(key.slice(prefix.length)));
    const data=keys.length?await raw.get(keys):{};
    await lease.assertActive();
    return Object.fromEntries(keys.filter(key=>Object.hasOwn(data,key)).map(key=>[key.slice(prefix.length),data[key]]));
  }
  async function run(){
    await checkpoint();
    const migration=createIndexedLibraryMigration(db,lease,{keyRange});
    let marker=await migration.status();
    if(marker&&marker.version!==1)throw Error('Unsupported IndexedDB migration marker');
    if(marker?.phase==='complete')return marker;
    if(!marker){
      const snapshot=await readSource();
      // applyReadingReset explicitly clears these two account-level states.
      // Only omit their null markers from V1's object validation. Copy and
      // verify the original values, even if only one is still null.
      const cleared=['ornaPdfStorageV1','ornaCloudSyncStatusV1'].filter(key=>snapshot[key]===null);
      const validation=cleared.length?{...snapshot}:snapshot;
      for(const key of cleared)delete validation[key];
      validateV1(validation);
      const books=(snapshot[BOOK_INDEX]||[]).map(entry=>snapshot[bookKey(entry.id)]);
      const metadata=Object.fromEntries(Object.entries(snapshot).filter(([key])=>key!==BOOK_INDEX&&!key.startsWith(BOOK_PREFIX)));
      const manifest=await manifestOf(snapshot);
      await checkpoint();
      marker=await migration.copy({books,metadata,manifest});
    }
    if(marker.phase==='copied'){
      // Before cutover the legacy data is still authoritative. If any writer
      // broke the exclusive barrier, preserve it and fail closed.
      const source=await readSource();
      verifyManifest(await manifestOf(source),marker.manifest);
      await checkpoint();
      marker=await migration.commit();
    }
    if(marker.phase!=='committed')throw Error('Invalid IndexedDB migration marker');
    // After cutover never reimport legacy bytes. Verify remaining values
    // against the durable manifest, tolerating a previous partial deletion.
    const remaining=await readSource();
    verifyManifest(await manifestOf(remaining),marker.manifest,{partial:true});
    await checkpoint();
    const keys=Object.keys(remaining).map(key=>libraryStorageKey(owner,key));
    for(let i=0;i<keys.length;i+=256){
      await checkpoint();
      await raw.remove(keys.slice(i,i+256));
    }
    await lease.assertActive();
    if(Object.keys(await readSource()).length)throw Error('Legacy migration cleanup incomplete');
    await checkpoint();
    return migration.complete();
  }
}
