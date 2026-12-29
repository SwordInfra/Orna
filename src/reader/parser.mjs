// The async head script and the Reader entry share one module per document.
let worker,disposed=false;
export function disposeParser(){
  disposed=true;
  worker?.destroy();
}
// Start only packaged code here. No URL, grant or bytes enter PDF.js until
// the usual source, account and cache checks have all completed.
export const parser=import('../../vendor/pdf.mjs').then(async({PDFWorker,GlobalWorkerOptions,getDocument,TextLayer})=>{
  if(disposed)throw new DOMException('Reader closed','AbortError');
  GlobalWorkerOptions.workerSrc=chrome.runtime.getURL('vendor/pdf.worker.mjs');
  worker=new PDFWorker();
  await worker.promise;
  return {TextLayer,getDocument:options=>getDocument({...options,worker})};
});
// A denied source or closed tab may never reach the await below.
parser.catch(()=>{});
