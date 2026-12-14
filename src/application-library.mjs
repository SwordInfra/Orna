// Application-facing account lease. IndexedDB commits are notified only
// after the transaction completes. Payloads are ephemeral, never persisted
// as a second copy of library data. Durable revisions repair missed events.
import {openLibraryDatabase} from './indexeddb-library.mjs';
import {openRoutedAccountLibrary} from './indexeddb-routing.mjs';

let opening;
function sharedDatabase(){
  if(!opening){
    const promise=openLibraryDatabase().then(db=>{
      db.addEventListener('versionchange',()=>{if(opening===promise)opening=undefined;});
      db.addEventListener('close',()=>{if(opening===promise)opening=undefined;});
      return db;
    }).catch(error=>{if(opening===promise)opening=undefined;throw error;});
    opening=promise;
  }
  return opening;
}
export async function openApplicationLibrary(raw,{db,locks,keyRange,channelFactory=name=>new BroadcastChannel(name)}={}){
  const listeners=new Set();
  let channel,disposed=false,seen=null,tail=Promise.resolve();
  const emit=changes=>{
    if(disposed)return;
    for(const fn of [...listeners])try{fn(changes,'local');}catch(error){console.error('Library change listener failed',error);}
  };
  function deliver({revision,changes}){
    if(disposed||!Number.isSafeInteger(revision)||revision<1||seen!==null&&revision<=seen)return;
    const reset=seen===null||revision!==seen+1||changes?.libraryReset===true;
    seen=revision;
    emit(reset?{libraryReset:true}:changes);
  }
  const queue=fn=>{
    const next=tail.then(fn);
    tail=next.catch(()=>{});
    return next;
  };
  const lease=await openRoutedAccountLibrary(raw,{db:db??await sharedDatabase(),locks,keyRange,onCommitted:event=>{
    deliver(event);
    try{channel?.postMessage(event);}catch{/* Revision reconciliation repairs dropped events. */}
  }});
  try{
    channel=channelFactory('orna-library-events:'+lease.accessId);
    channel.onmessage=event=>{void queue(async()=>{
      if(disposed)return;
      await lease.assertActive();deliver(event.data);
    }).catch(()=>{});};
    // Subscribe before reading the baseline. The initial read and any
    // queued notification are serialized, so no gap can be mistaken for
    // a precise incremental update.
    await queue(async()=>{seen=await lease.revision();});
    await lease.assertActive();
  }catch(error){channel?.close();throw error;}
  return {...lease,
    onChanged:{addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn)},
    reconcile:()=>queue(async()=>{
      if(disposed)throw Error('Library lease disposed');
      const revision=await lease.revision();
      if(revision!==seen){seen=revision;emit({libraryReset:true});}
    }),
    dispose(){disposed=true;listeners.clear();channel?.close();}
  };
}
