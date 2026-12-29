// The background and the MIME document are separate extension contexts.
// Keep one short-lived buffer. Only the already authorized reader-open reply
// can issue its one-use ticket. Never put a buffer into runtime JSON.
export function createCacheTransfer({worker=globalThis,readerUrl,signal,check,ttl=5000}){
  let slot,loading=false;
  function drop(){
    if(!slot)return;
    clearTimeout(slot.timer);
    worker.removeEventListener('message',receive);
    slot=undefined;
  }
  function clear(recordId){
    if(!slot||recordId!==undefined&&slot.id!==recordId)return;
    slot.revoked=true;
    drop();
  }
  signal.addEventListener('abort',()=>clear(),{once:true});
  function prepare(tabId,book,source,load){
    // Do not displace an issued ticket or run two speculative reads. A
    // second tab can still use its own normal authenticated cache lookup.
    if(loading||slot?.ticket||signal.aborted||!Number.isInteger(tabId)||!worker.addEventListener)return;
    drop();
    const item=slot={tabId,id:book.id,createdAt:book.firstOpenedAt,source};
    item.timer=setTimeout(drop,ttl);
    loading=true;
    item.bytes=Promise.resolve().then(load).catch(()=>undefined);
    void item.bytes.then(bytes=>{
      loading=false;
      if(!bytes&&slot===item&&!item.ticket)drop();
    });
  }
  function offer(tabId,book,source){
    if(!slot||slot.ticket||slot.claimed||slot.tabId!==tabId||slot.source!==source||
       slot.id!==book.id||slot.createdAt!==book.firstOpenedAt)return;
    slot.ticket=crypto.randomUUID();
    worker.addEventListener('message',receive);
    return slot.ticket;
  }
  function receive(event){
    if(!slot?.ticket||event.source?.type!=='window'||event.source.url!==readerUrl||
       event.data?.type!=='orna-reader-cache'||event.data.ticket!==slot.ticket||event.ports?.length!==1)return;
    const item=slot,port=event.ports[0];
    // Consume before any await. A reset during verification invalidates item.
    item.ticket=null;
    item.claimed=true;
    worker.removeEventListener('message',receive);
    event.waitUntil((async()=>{
      try{
        const bytes=await item.bytes;
        const allowed=await check(item.tabId,item.source).catch(()=>false);
        if(!allowed||item.revoked||signal.aborted)port.postMessage({denied:true});
        else if(bytes&&slot===item)port.postMessage({bytes},[bytes.buffer]);
        else port.postMessage({miss:true});
      }finally{
        if(slot===item)drop();
        port.close();
      }
    })());
  }
  return {prepare,offer,clear};
}

// If the worker has slept or the browser lacks a controller, use the
// original IndexedDB path. Revocation and cancellation must fail closed.
export async function receiveCachedPdf(ticket,signal,controller=globalThis.navigator?.serviceWorker?.controller,timeout=250){
  signal.throwIfAborted();
  if(!ticket||!controller)return;
  const {port1,port2}=new MessageChannel();
  return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>finish(),timeout);
    function finish(bytes,error){
      clearTimeout(timer);
      signal.removeEventListener('abort',abort);
      port1.close();
      if(error)reject(error);
      else resolve(bytes);
    }
    function abort(){finish(null,signal.reason);}
    signal.addEventListener('abort',abort,{once:true});
    port1.onmessage=({data})=>{
      if(data?.denied)return finish(null,Error('无法读取 PDF。'));
      // null is an authenticated miss. An unavailable channel returns
      // undefined and requires a fresh live grant before falling back.
      if(data?.miss)return finish(null);
      finish(data?.bytes instanceof Uint8Array&&data.bytes.length?data.bytes:undefined);
    };
    port1.onmessageerror=()=>finish();
    try{controller.postMessage({type:'orna-reader-cache',ticket},[port2]);}
    catch{port2.close();finish();}
  });
}
