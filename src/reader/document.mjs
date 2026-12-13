// Accept only bytes supplied by an authorized source adapter. Never fetch a
// caller-controlled URL here; MIME streams and explicit sources have different
// authorization and replay semantics. The caller owns the source and gate.
export async function openReaderDocument(data,{getDocument,resourceUrl,signal,onPassword}){
  if(!(data instanceof Uint8Array)||!data.byteLength)throw Error('PDF bytes required');
  signal?.throwIfAborted();
  const task=getDocument({
    data,isEvalSupported:false,useSystemFonts:true,useWorkerFetch:false,
    cMapUrl:resourceUrl('vendor/cmaps/'),cMapPacked:true,
    standardFontDataUrl:resourceUrl('vendor/standard_fonts/'),
    wasmUrl:resourceUrl('vendor/wasm/'),iccUrl:resourceUrl('vendor/iccs/')
  });
  let closing,rejectStop,closed=false;
  const stopped=new Promise((_,reject)=>{rejectStop=reject;});
  const close=()=>{
    if(closing)return closing;
    closed=true;
    signal?.removeEventListener('abort',abort);
    rejectStop(signal?.reason??new Error('PDF session closed'));
    closing=Promise.resolve().then(()=>task.destroy());
    return closing;
  };
  const abort=()=>{void close().catch(()=>{});};
  signal?.addEventListener('abort',abort,{once:true});
  task.onPassword=(provide,reason)=>{
    void Promise.resolve().then(async()=>{
      if(closed)return;
      if(!onPassword)throw Error('PDF password required');
      const password=await onPassword(reason);
      if(closed)return;
      if(typeof password!=='string')throw Error('PDF password cancelled');
      provide(password);
    }).catch(error=>{
      rejectStop(error);
      void close().catch(()=>{});
    });
  };
  try{
    if(signal?.aborted)abort();
    const pdf=await Promise.race([task.promise,stopped]);
    signal?.throwIfAborted();
    return {pdf,close};
  }catch(error){
    await close().catch(()=>{});
    throw error;
  }
}
