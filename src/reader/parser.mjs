// The head script and entry share one parser per document. Start only
// packaged code here. Authorization and PDF bytes stay in the entry module.
const src=chrome.runtime.getURL('vendor/pdf.worker.mjs');
let worker,port,cancelStartup,disposed=false;
export function disposeParser(){
  if(disposed)return;
  disposed=true;
  cancelStartup?.();
  worker?.destroy();
  // PDFWorker does not own a port passed by its caller.
  port?.terminate();
}

function preparePort(){
  try{port=new Worker(src,{type:'module'});}catch{return;}
  // PDFWorker({port}) resolves immediately. Match the bundled PDF.js
  // readiness check before supplying our port, even on a slow device.
  return new Promise(resolve=>{
    const timer=setTimeout(fallback,3000);
    function finish(ready){
      port.onmessage=port.onerror=port.onmessageerror=null;
      clearTimeout(timer);
      cancelStartup=null;
      if(!ready){port.terminate();port=null;}
      resolve(port);
    }
    function fallback(){finish(false);}
    port.onmessage=({data})=>finish(data?.sourceName==='worker'&&data.targetName==='main'&&
      data.action==='ready'&&data.data instanceof Uint8Array);
    port.onerror=port.onmessageerror=fallback;
    cancelStartup=fallback;
  });
}

export const parser=Promise.all([import('../../vendor/pdf.mjs'),preparePort()]).then(async([pdf,readyPort])=>{
  if(disposed)throw new DOMException('Reader closed','AbortError');
  const {PDFWorker,GlobalWorkerOptions,getDocument,TextLayer,PDFDataRangeTransport}=pdf;
  GlobalWorkerOptions.workerSrc=src;
  // Preserve PDF.js's own fallback if a native module worker cannot start.
  worker=readyPort?new PDFWorker({port:readyPort}):new PDFWorker();
  await worker.promise;
  return {TextLayer,PDFDataRangeTransport,getDocument:options=>getDocument({...options,worker})};
});
// A denied source or closed tab may never reach the await in entry.mjs.
parser.catch(disposeParser);
