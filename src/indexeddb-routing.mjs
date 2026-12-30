// Storage-compatible routing for all account-owned consumers. The production
// caller must route every legacy reader/writer through this facade before
// invoking migrate(); notifications and lifecycle wiring are separate.
import {openAccountLibrary,isLibraryStorageKey} from './account-library-storage.mjs';
import {withAccountEpochLock} from './account-epoch-lock.mjs';
import {createIndexedLibrary,createIndexedLibraryMigration,libraryRoute} from './indexeddb-library.mjs';
import {migrateAccountLibrary} from './indexeddb-migration.mjs';
import {LIBRARY_KEY} from './cloud-library.mjs';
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
async function applyPatch(library,patch,removed=[],sync){
  const keys=keysFor([...Object.keys(patch),...removed]);
  if(removed.includes(BOOK_INDEX))throw Error('Cannot remove library membership');
  const {revision,data}=await library.readKeys(keys,{expectedLibraryRevision:sync?.expectedLibraryRevision});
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
  const result=await library.mutate({puts,deletes,metadata,removeMetadata,expectedRevision:revision,orderIds,sync});
  const changes={};
  if(result.changed)for(const key of keys){
    const oldValue=data[key],newValue=removed.includes(key)||recordKey(key)&&patch[key]===null?undefined:patch[key];
    if(!same(oldValue,newValue))changes[key]={
      ...(oldValue!==undefined?{oldValue}:{}),...(newValue!==undefined?{newValue}:{})
    };
  }
  return {...result,changes};
}

export async function openRoutedAccountLibrary(raw,{db,locks=globalThis.navigator?.locks,keyRange=globalThis.IDBKeyRange,onCommitted=()=>{}}={}){
  if(!db||typeof locks?.request!=='function')throw Error('Exclusive library lock unavailable');
  const lease=await openAccountLibrary(raw);
  const library=createIndexedLibrary(db,lease,{keyRange});
  const migration=createIndexedLibraryMigration(db,lease,{keyRange});
  const name='orna-library-storage:'+encodeURIComponent(lease.owner);
  const withLocks=(mode,run)=>withAccountEpochLock(locks,'shared',()=>locks.request(name,{mode},async lock=>{
    if(!lock||lock.name!==name||lock.mode!==mode)throw Error('Library lock not held');
    return run(lock);
  }));
  const locked=(mode,run)=>withLocks(mode,async lock=>{
    await lease.assertActive();
    const result=await run(lock);
    await lease.assertActive();
    return result;
  });
  const notify=value=>{try{onCommitted(value);}catch{ /* A committed write cannot be rolled back by notification failure. */ }};
  const route=async()=>libraryRoute(await migration.status());
  // Enrollment is only available after verified cutover. A stale page must
  // never read from or write to the old membership array.
  const indexed=(mode,fn)=>locked(mode,async()=>{
    if(await route()!=='indexeddb')throw Error('Library migration required');
    return fn();
  });
  return {
    recoveryBatch(after,limit){
      return indexed('shared',()=>library.recoveryBatch(after,limit));
    },
    queryPage(filters){
      // A single guarded transaction checks the lease on both sides and
      // reads the cutover marker with the rows. Keep both shared locks.
      return withLocks('shared',()=>library.query(filters,{routedPage:true}));
    },
    readView(extras,cursor){
      const keys=keysFor(extras);
      return locked('shared',async()=>await route()==='indexeddb'?library.readView(keys,cursor):undefined);
    },
    readSnapshot(extras){
      const list=keysFor(extras);
      if(list.includes(BOOK_INDEX)||list.some(recordKey))throw Error('Expected metadata keys');
      return locked('shared',async()=>await route()==='indexeddb'
        ?(await library.readKeys(list,{includeBooks:true})).data:undefined);
    },
    findTracked:raw=>indexed('shared',()=>library.findTracked(raw)),
    enroll(raw,prepare){
      return indexed('exclusive',async()=>{
        const {book,previous,shelves,previousShelves,changed,revision}=await library.enroll(raw,prepare);
        if(changed){
          const changes={};
          if(!same(previous,book))changes[BOOK_PREFIX+book.id]={
            ...(previous?{oldValue:previous}:{}),newValue:book
          };
          if(shelves&&!same(previousShelves,shelves))changes.shelves={oldValue:previousShelves,newValue:shelves};
          notify({revision,changes});
        }
        return {book,added:!previous};
      });
    },
    owner:lease.owner,accessId:lease.accessId,assertActive:lease.assertActive,readActiveAccount:lease.readActiveAccount,
    commitCatalogPage(input){
      const page=structuredClone(input);
      return indexed('exclusive',async()=>{
        const {revision,libraryRevision,previousShelves}=await library.commitCatalogPage(page);
        const changes={[LIBRARY_KEY]:page.morePages?{morePages:true}:{}};
        for(const book of page.books)changes[BOOK_PREFIX+book.id]={newValue:book};
        if(!same(previousShelves,page.shelves))changes.shelves={oldValue:previousShelves,newValue:page.shelves};
        notify({revision,changes});
        return libraryRevision;
      });
    },
    catalogCheckpoint(){
      return locked('shared',async()=>await route()==='legacy'?null:library.catalogCheckpoint());
    },
    revision(){
      return locked('shared',async()=>{
        const marker=await migration.status();
        if(marker&&marker.version!==1)throw Error('Unsupported library migration marker');
        return marker?.phase==='committed'||marker?.phase==='complete'?library.revision():null;
      });
    },
    activityKeys(){return locked('shared',async()=>await route()==='legacy'?lease.activityKeys():library.activityKeys());},
    activityDays(){return locked('shared',async()=>await route()==='legacy'?lease.activityDays():library.activityDays());},
    get(keys){
      const list=keysFor(keys);
      // Check cutover and read the selected records in one guarded transaction.
      // Both readKeys and the legacy lease verify the account on both sides.
      return withLocks('shared',async()=>{
        const result=await library.readKeys(list,{routed:true});
        return result?result.data:lease.get(list);
      });
    },
    set(patch,options){
      const values=structuredClone(patch),sync=structuredClone(options);
      keysFor(Object.keys(values));
      return locked('exclusive',async()=>{
        if(await route()==='legacy'){
          if(sync!==undefined)throw Error('Library migration required for catalog sync writes');
          return lease.set(values);
        }
        const result=await applyPatch(library,values,[],sync);
        if(result.changed)notify({revision:result.revision,changes:result.changes});
        return result.libraryRevision;
      });
    },
    remove(keys){
      const list=keysFor(keys);
      return locked('exclusive',async()=>{
        if(await route()==='legacy')return lease.remove(list);
        const result=await applyPatch(library,{},list);
        if(result.changed)notify({revision:result.revision,changes:result.changes});
      });
    },
    migrate(){
      return locked('exclusive',async lock=>{
        let held=true;
        const before=await migration.status();
        try{
          return await migrateAccountLibrary(db,raw,lease,{keyRange,assertExclusive:async()=>{
            if(!held||lock.mode!=='exclusive')throw Error('Exclusive library lock not held');
          }});
        }finally{
          held=false;
          // Cleanup may fail after the durable cutover. Notify even then.
          if(before?.phase!=='committed'&&before?.phase!=='complete'){
            try{
              const after=await migration.status();
              if(after?.phase==='committed'||after?.phase==='complete')
                notify({revision:await library.revision(),changes:{libraryReset:true}});
            }catch{}
          }
        }
      });
    }
  };
}
