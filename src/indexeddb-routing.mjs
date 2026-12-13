// Storage-compatible routing for all account-owned consumers. The production
// caller must route every legacy reader/writer through this facade before
// invoking migrate(); notifications and lifecycle wiring are separate.
import {openAccountLibrary,isLibraryStorageKey} from './account-library-storage.mjs';
import {createIndexedLibrary,createIndexedLibraryMigration} from './indexeddb-library.mjs';
import {migrateAccountLibrary} from './indexeddb-migration.mjs';
import {BOOK_INDEX,BOOK_PREFIX,identity} from './record-store.mjs';

const same=(a,b)=>{
  if(Object.is(a,b))return true;
  if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return false;
  const keys=Object.keys(a);
  return keys.length===Object.keys(b).length&&keys.every(k=>Object.hasOwn(b,k)&&same(a[k],b[k]));
};
function keysFor(keys){
  const list=Array.isArray(keys)?keys:[keys];
  if(!list.every(isLibraryStorageKey))throw Error('Invalid account library key');
  return [...new Set(list)];
}
const recordKey=key=>key.startsWith(BOOK_PREFIX);
const idOf=key=>key.slice(BOOK_PREFIX.length);
function validateIndex(index){
  if(!Array.isArray(index)||index.some(item=>!item||typeof item.id!=='string'||!item.id)||
    new Set(index.map(item=>item.id)).size!==index.length)throw Error('Invalid library membership');
}
async function applyPatch(library,patch,removed=[]){
  const keys=keysFor([...Object.keys(patch),...removed]);
  if(removed.includes(BOOK_INDEX))throw Error('Cannot remove library membership');
  const {revision,data}=await library.readKeys(keys);
  const puts=[],deletes=[],metadata={},removeMetadata=[];
  const index=Object.hasOwn(patch,BOOK_INDEX)?patch[BOOK_INDEX]:undefined;
  const hasIndex=Object.hasOwn(patch,BOOK_INDEX);
  if(hasIndex)validateIndex(index);
  for(const key of keys){
    if(key===BOOK_INDEX)continue;
    const remove=removed.includes(key);
    if(recordKey(key)){
      const previous=data[key],next=remove?null:patch[key];
      if(next===null){
        if(previous){if(!hasIndex)throw Error('Library membership change requires index');deletes.push(idOf(key));}
      }else{
        if(!next||next.id!==idOf(key))throw Error('Invalid record identity');
        if(!hasIndex){
          if(!previous)throw Error('Library membership change requires index');
          if(!same(identity(previous),identity(next)))throw Error('Library identity change requires index');
        }
        puts.push(next);
      }
    }else if(remove)removeMetadata.push(key);
    else metadata[key]=patch[key];
  }
  let orderIds;
  if(hasIndex){
    const members=new Map((data[BOOK_INDEX]||[]).map(item=>[item.id,item]));
    for(const id of deletes)members.delete(id);
    for(const book of puts)members.set(book.id,identity(book));
    if(index.length!==members.size||index.some(item=>!same(item,members.get(item.id))))
      throw Error('Library membership/identity mismatch');
    orderIds=index.map(item=>item.id);
  }
  return library.mutate({puts,deletes,metadata,removeMetadata,expectedRevision:revision,orderIds});
}

export async function openRoutedAccountLibrary(raw,{db,locks=globalThis.navigator?.locks,keyRange=globalThis.IDBKeyRange}={}){
  if(!db||typeof locks?.request!=='function')throw Error('Exclusive library lock unavailable');
  const lease=await openAccountLibrary(raw);
  const library=createIndexedLibrary(db,lease,{keyRange});
  const migration=createIndexedLibraryMigration(db,lease,{keyRange});
  const name='orna-library-storage:'+encodeURIComponent(lease.owner);
  const locked=(mode,run)=>locks.request(name,{mode},async lock=>{
    if(!lock||lock.name!==name||lock.mode!==mode)throw Error('Library lock not held');
    await lease.assertActive();
    const result=await run(lock);
    await lease.assertActive();
    return result;
  });
  const route=async()=>{
    const marker=await migration.status();
    if(!marker)return 'legacy';
    if(marker.version!==1)throw Error('Unsupported library migration marker');
    if(marker.phase==='committed'||marker.phase==='complete')return 'indexeddb';
    // A stopped worker may have copied the old library. Only migration
    // recovery can decide whether the original snapshot is still valid.
    throw Error('Library migration awaiting recovery');
  };
  return {
    owner:lease.owner,accessId:lease.accessId,assertActive:lease.assertActive,
    get(keys){
      const list=keysFor(keys);
      return locked('shared',async()=>await route()==='legacy'?lease.get(list):(await library.readKeys(list)).data);
    },
    set(patch){
      const values=structuredClone(patch);
      keysFor(Object.keys(values));
      return locked('exclusive',async()=>{
        if(await route()==='legacy')return lease.set(values);
        await applyPatch(library,values);
      });
    },
    remove(keys){
      const list=keysFor(keys);
      return locked('exclusive',async()=>{
        if(await route()==='legacy')return lease.remove(list);
        await applyPatch(library,{},list);
      });
    },
    migrate(){
      return locked('exclusive',async lock=>{
        let held=true;
        try{
          return await migrateAccountLibrary(db,raw,lease,{keyRange,assertExclusive:async()=>{
            if(!held||lock.mode!=='exclusive')throw Error('Exclusive library lock not held');
          }});
        }finally{held=false;}
      });
    }
  };
}
