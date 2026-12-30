// PDF.js can combine adjacent chunks into one request. Its range reader
// closes on the first reply, so return one buffer per requested interval.
function rangeInput(source,Transport,fail){
  const {length,chunkSize,initialData}=source??{};
  if(typeof Transport!=='function'||!Number.isSafeInteger(length)||length<=0||
     !Number.isSafeInteger(chunkSize)||chunkSize<=0||!(initialData instanceof Uint8Array)||
     initialData.length!==Math.min(length,chunkSize)||typeof source.read!=='function')
    throw Error('PDF bytes required');
  const range=new Transport(length,initialData,true);
  const queue=[];
  let active=0,aborted=false;
  range.abort=()=>{aborted=true;queue.length=0;};
  range.requestDataRange=(begin,end)=>{
    if(aborted)return;
    if(!Number.isSafeInteger(begin)||!Number.isSafeInteger(end)||begin<0||begin>=end||
       end>length||begin%chunkSize||(end!==length&&end%chunkSize)){
      queueMicrotask(()=>fail(Error('Invalid PDF range')));return;
    }
    queue.push({begin,end,next:begin,remaining:end-begin});
    queueMicrotask(pump);
  };
  function pump(){
    while(!aborted&&queue.length&&active<3){
      const request=queue[0],start=request.next;
      request.next=Math.min(start+chunkSize,request.end);
      if(request.next===request.end)queue.shift();
      active++;
      void read(request,start,request.next);
    }
  }
  async function read(request,start,stop){
    try{
      const part=await source.read(start,stop);
      if(aborted)return;
      if(!(part instanceof Uint8Array)||part.length!==stop-start)throw Error('Incomplete PDF range');
      const {begin,end}=request;
      if(start===begin&&stop===end)range.onDataRange(begin,part);
      else{
        request.bytes??=new Uint8Array(end-begin);
        request.bytes.set(part,start-begin);
        request.remaining-=part.length;
        if(!request.remaining)range.onDataRange(begin,request.bytes);
      }
    }catch(error){
      if(!aborted)fail(error);
    }finally{active--;pump();}
  }
  return {range,rangeChunkSize:chunkSize,disableAutoFetch:true,disableStream:true};
}

// Accept only bytes supplied by an authorized source adapter. Never fetch a
// caller-controlled URL here; MIME streams and explicit sources have different
// authorization and replay semantics. The caller owns the source and gate.
export async function openReaderDocument(data,{getDocument,resourceUrl,signal,onPassword,
  PDFDataRangeTransport,onRangeError,abortPendingRange}){
  signal?.throwIfAborted();
  const input=data instanceof Uint8Array&&data.byteLength?{data}:rangeInput(data,PDFDataRangeTransport,rangeFailed);
  const task=getDocument({
    ...input,isEvalSupported:false,useSystemFonts:true,useWorkerFetch:false,
    cMapUrl:resourceUrl('vendor/cmaps/'),cMapPacked:true,
    standardFontDataUrl:resourceUrl('vendor/standard_fonts/'),
    wasmUrl:resourceUrl('vendor/wasm/'),iccUrl:resourceUrl('vendor/iccs/')
  });
  let closing,rejectStop,closed=false,opened=false,failedRange=false;
  const stopped=new Promise((_,reject)=>{rejectStop=reject;});
  const close=()=>{
    if(closing)return closing;
    closed=true;
    input.range?.abort();
    signal?.removeEventListener('abort',abort);
    rejectStop(signal?.reason??new Error('PDF session closed'));
    // A loading worker waiting for a range cannot accept an error reply.
    // PDF.js can reject an internal worker task on graceful termination
    // here. The Reader owns a dedicated worker it can discard instead.
    const interrupt=input.range&&!opened&&(failedRange||signal?.aborted)&&abortPendingRange;
    closing=Promise.resolve().then(()=>interrupt?interrupt():task.destroy());
    return closing;
  };
  const abort=()=>{void close().catch(()=>{});};
  function rangeFailed(error){
    if(closed)return;
    // There is no error reply on PDFDataRangeTransport. Reject a pending
    // opening explicitly and notify the view if it is already in use.
    failedRange=true;
    rejectStop(error);
    abort();
    void Promise.resolve().then(()=>onRangeError?.(error)).catch(()=>{});
  }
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
    opened=true;
    return {pdf,close};
  }catch(error){
    await close().catch(()=>{});
    throw error;
  }
}
