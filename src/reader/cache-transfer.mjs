import {createOpeningCanvasCache} from './opening-canvas.mjs';

// The background and the MIME document are separate extension contexts.
// An early port only reserves a reply path. The matching reader-open must
// still authorize the tab, book and grant before any byte can leave.
export function createCacheTransfer({worker=globalThis,readerUrl,signal,check,ttl=5000}){
  let slot,loading=false;
  const canvases=createOpeningCanvasCache();
  function closeEarly(item){
    item.early?.port.close();
    item.early?.done();
    item.early=null;
  }
  function drop(){
    if(!slot)return;
    closeEarly(slot);
    clearTimeout(slot.timer);
    worker.removeEventListener('message',receive);
    slot=undefined;
  }
  function clear(recordId){
    canvases.clear(recordId);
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
    worker.addEventListener('message',receive);
    item.timer=setTimeout(drop,ttl);
    loading=true;
    item.bytes=Promise.resolve().then(()=>load(proof=>{item.proof=proof;})).catch(()=>undefined);
    void item.bytes.then(bytes=>{
      loading=false;
      if(!bytes&&slot===item&&!item.ticket)drop();
    });
  }
  function offer(tabId,book,source,nonce){
    if(!slot||slot.ticket||slot.claimed||slot.tabId!==tabId||slot.source!==source||
       slot.id!==book.id||slot.createdAt!==book.firstOpenedAt)return;
    if(slot.early&&slot.early.nonce===nonce){
      const {port,done}=slot.early;
      slot.early=null;
      void send(slot,port,true).then(done,done);
      return nonce;
    }
    closeEarly(slot);
    slot.ticket=crypto.randomUUID();
    return slot.ticket;
  }
  function receive(event){
    if(!slot||slot.claimed||event.source?.type!=='window'||event.source.url!==readerUrl||event.ports?.length!==1)return;
    const {type,nonce,ticket}=event.data??{},port=event.ports[0];
    if(type==='orna-reader-connect'){
      if(slot.early||slot.ticket||typeof nonce!=='string'||nonce.length!==36){port.close();return;}
      const {promise,resolve}=Promise.withResolvers();
      slot.early={nonce,port,done:resolve};
      event.waitUntil(promise);
    }else if(type==='orna-reader-cache'&&slot.ticket&&ticket===slot.ticket){
      event.waitUntil(send(slot,port));
    }
  }
  async function send(item,port,connected=false){
    // Consume before any await. A reset during verification invalidates item.
    item.ticket=null;
    item.claimed=true;
    worker.removeEventListener('message',receive);
    try{
      const bytes=await item.bytes;
      const allowed=await check(item.tabId,item.source).catch(()=>false);
      if(!allowed||item.revoked||signal.aborted)port.postMessage({denied:true});
      else if(bytes&&slot===item){
        try{
          const canvas=connected?canvases.attach(item.id,item.proof):undefined;
          port.postMessage({bytes,canvas},canvas?[bytes.buffer,canvas.reply]:[bytes.buffer]);
        }catch{
          canvases.clear(item.id);
          port.postMessage({bytes},[bytes.buffer]);
        }
      }
      else port.postMessage({miss:true});
    }finally{
      if(slot===item)drop();
      port.close();
    }
  }
  return {prepare,offer,clear};
}

// Send the same random identifier through the trusted runtime request and
// the transferable port. A late or unmatched port gets no document.
export function connectCache(controller=globalThis.navigator?.serviceWorker?.controller){
  if(!controller)return;
  const {port1,port2}=new MessageChannel(),nonce=crypto.randomUUID();
  try{
    controller.postMessage({type:'orna-reader-connect',nonce},[port2]);
    return {nonce,port:port1};
  }catch{port1.close();port2.close();}
}

// If the worker has slept or the browser lacks a controller, use the
// original IndexedDB path. Revocation and cancellation must fail closed.
export async function receiveCachedPdf(ticket,signal,controller=globalThis.navigator?.serviceWorker?.controller,timeout=250){
  signal.throwIfAborted();
  const early=ticket?.port;
  if(!ticket||!controller&&!early)return;
  const {port1,port2}=early?{port1:early}:new MessageChannel();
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
      if(early&&data?.canvas)ticket.canvas=data.canvas;
      finish(data?.bytes instanceof Uint8Array&&data.bytes.length?data.bytes:undefined);
    };
    port1.onmessageerror=()=>finish();
    if(early)return;
    try{controller.postMessage({type:'orna-reader-cache',ticket},[port2]);}
    catch{port2.close();finish();}
  });
}
