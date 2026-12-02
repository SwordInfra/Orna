import {readerDocumentUrl,recordKind,cloudReaderPath} from '../core.mjs';
const LIMIT=96*1024*1024,CHUNK=192*1024;

// Explicit user-initiated diagnostic only. Keep the same page-fetch + isolated
// script transfer used in the real Safari V2.1 trial. No screenshot or rendering.
export function createSafariGeometryProgress(api,{parse=readGeometry,resolve=async(tab)=>{
  const result=await api.runtime.sendMessage({namespace:'weblibrary',type:'resolve-pdf-reader',tabId:tab.id,expectedUrl:tab.url});
  return result?.ok?result.reader:null;
}}={}){
  const run=async(tabId,func,args=[])=>{
    const rows=await api.scripting.executeScript({target:{tabId},func,args});
    if(rows?.length!==1||rows[0].error)throw Error('Safari PDF script failed');
    return rows[0].result;
  };
  return {
    async start(tab,book,language,onProgress=()=>{}){
      const url=readerDocumentUrl(tab?.url);
      if(!Number.isInteger(tab?.id)||!url||!book?.tracked||recordKind(book)!=='pdf')throw Error('Select a saved native PDF first');
      const alias=Boolean(cloudReaderPath(url));
      const reader=await resolve(tab);
      if(reader?.bookId!==book.id||(alias&&!reader.scope))throw Error('Select a saved native PDF first');
      const token=crypto.randomUUID();
      await api.scripting.executeScript({target:{tabId:tab.id},files:['src/browser/safari-content.bundle.js']});
      try{
        const size=await run(tab.id,(u,t)=>globalThis.__ornaSafariGeometry.begin(u,t),[url,token]);
        if(!Number.isSafeInteger(size)||size<5||size>LIMIT)throw Error('Invalid PDF size');
        const bytes=new Uint8Array(size);
        for(let at=0;at<size;at+=CHUNK){
          const encoded=await run(tab.id,(u,t,o)=>globalThis.__ornaSafariGeometry.chunk(u,t,o),[url,token,at]);
          const raw=atob(encoded);
          if(raw.length!==Math.min(CHUNK,size-at))throw Error('Incomplete PDF transfer');
          for(let i=0;i<raw.length;i++)bytes[at+i]=raw.charCodeAt(i);
          onProgress('bytes',Math.min(size,at+CHUNK),size);
        }
        await run(tab.id,t=>globalThis.__ornaSafariGeometry.release(t),[token]);
        const pages=await parse(bytes,api,onProgress);
        // Navigation, including same-URL reloads, cannot use old geometry:
        // the isolated global is document-scoped, and the document ticket must
        // still be present when we finish. The start function verifies identity.
        const current=await api.tabs.get(tab.id);
        if(current?.url!==tab.url||current.pendingUrl)throw Error('PDF tab changed');
        const latest=await resolve(current);
        if(latest?.bookId!==book.id||latest.scope!==reader.scope)throw Error('PDF record or account changed');
        return await run(tab.id,(u,t,id,p,l,s)=>globalThis.__ornaSafariGeometry.start(u,t,id,p,l,s),[url,token,book.id,pages,language,reader.scope??null]);
      }finally{await run(tab.id,t=>globalThis.__ornaSafariGeometry?.finish(t),[token]).catch(()=>{});}
    }
  };
}
async function readGeometry(data,api,onProgress){
  const {getDocument,GlobalWorkerOptions}=await import('../../vendor/pdf.mjs');
  GlobalWorkerOptions.workerSrc=api.runtime.getURL('vendor/pdf.worker.mjs');
  const task=getDocument({data,isEvalSupported:false,disableFontFace:true});
  try{
    const pdf=await task.promise;
    if(pdf.numPages<1||pdf.numPages>20000)throw Error('PDF page limit exceeded');
    const pages=[];
    for(let i=1;i<=pdf.numPages;i++){
      const page=await pdf.getPage(i),v=page.getViewport({scale:1});
      pages.push({w:v.width,h:v.height,rotation:page.rotate});page.cleanup();
      if(i%20===0||i===pdf.numPages)onProgress('pages',i,pdf.numPages);
    }
    return pages;
  }finally{await task.destroy();}
}
