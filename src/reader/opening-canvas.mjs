// One lossless canvas in the current account worker. No persistent store,
// no polling and no separate document lookup. A suspended worker can forget it.
const MAX_PIXELS=8_000_000,MAX_BYTES=2*1024*1024;
export function createOpeningCanvasCache(){
  let saved,pending;
  function clear(id){
    if(saved&&(id===undefined||saved.id===id)){
      clearTimeout(saved.timer);saved=undefined;
    }
    if(pending&&(id===undefined||pending.id===id)){
      clearTimeout(pending.timer);pending.port.close();pending=undefined;
    }
  }
  function attach(id,proof){
    if(!proof||typeof MessageChannel!=='function')return;
    const image=saved?.id===id&&saved.proof===proof&&saved.expires>Date.now()?saved.image:undefined;
    clear();
    const {port1,port2}=new MessageChannel();
    const request=pending={id,port:port1,timer:setTimeout(clear,3000)};
    port1.onmessage=({data})=>{
      if(request!==pending)return;
      clear();
      const next=data?.reuse?image:data;
      if(!next||typeof next.key!=='string'||next.key.length>256||
         !(next.png instanceof ArrayBuffer)||!next.png.byteLength||next.png.byteLength>MAX_BYTES)return;
      saved={id,proof,image:{key:next.key,png:next.png},expires:Date.now()+30000,timer:setTimeout(clear,30000)};
    };
    return {image,reply:port2};
  }
  return {attach,clear};
}

// The page is usable only after the new document opens. Never retain
// password-protected content, form state or Reader overlays.
export function openingCanvas(channel,pdf,signal){
  if(!channel)return;
  const {reply}=channel;
  let image=channel.image,used=false,key;
  channel.image=null;
  function close(){image=null;key=null;reply.close();signal.removeEventListener('abort',close);}
  if(signal.aborted||typeof globalThis.createImageBitmap!=='function'){close();return;}
  signal.addEventListener('abort',close,{once:true});
  // Check eligibility alongside the opening page request. An unresponsive
  // metadata lookup or decoder must never hold up normal PDF.js rendering.
  const eligible=Promise.resolve().then(()=>pdf.getMetadata()).then(({info})=>
    info.EncryptFilterName===null&&info.IsAcroFormPresent===false&&info.IsXFAPresent===false
  ).catch(()=>false);
  return {
    restore(canvas,number,scale,dpr,abort){
      if(canvas.width*canvas.height>MAX_PIXELS){close();return false;}
      key=JSON.stringify([number,scale,dpr,canvas.width,canvas.height]);
      if(image?.key!==key){image=null;return false;}
      let timer;
      const timeout=new Promise(resolve=>{
        timer=setTimeout(()=>{close();resolve(false);},80);
      });
      const paint=eligible.then(async allowed=>{
        if(!allowed||!image||abort.aborted||signal.aborted)return false;
        let bitmap;
        try{
          bitmap=await createImageBitmap(new Blob([image.png],{type:'image/png'}));
          if(!image||abort.aborted||signal.aborted||bitmap.width!==canvas.width||bitmap.height!==canvas.height)return false;
          canvas.getContext('2d').drawImage(bitmap,0,0);
          used=true;
          return true;
        }catch{return false;}
        finally{bitmap?.close();image=null;}
      });
      return Promise.race([paint,timeout]).finally(()=>clearTimeout(timer));
    },
    async save(canvas,abort){
      try{
        if(!key||abort.aborted||signal.aborted||!await eligible||!key||abort.aborted||signal.aborted)return;
        if(used){reply.postMessage({reuse:true});return;}
        const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
        if(!blob?.size||blob.size>MAX_BYTES||blob.type!=='image/png')return;
        const png=await blob.arrayBuffer();
        if(!abort.aborted&&!signal.aborted)reply.postMessage({key,png},[png]);
      }catch{/* Eviction or an unsupported canvas must not affect reading. */}
      finally{close();}
    },
    close
  };
}
