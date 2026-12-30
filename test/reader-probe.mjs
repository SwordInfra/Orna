import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

// Runs only in the disposable extension, after authorized bytes are
// available. Bind to the MIME tab for both public and private PDFs.
// Never forward URLs or PDF data.
async function probeReader(tabId,archiveBytes){
  if(!Number.isInteger(tabId)||tabId<0)throw Error('Missing MIME tab');
  let archive;
  if(archiveBytes instanceof Uint8Array&&new TextDecoder().decode(archiveBytes.subarray(0,5))==='%PDF-'){
    const bytes=archiveBytes.byteLength;
    const hash=await crypto.subtle.digest('SHA-256',archiveBytes);
    archive={bytes,sha256:Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,'0')).join('')};
  }
  chrome.runtime.onMessage.addListener((message,sender,reply)=>{
    if(sender.id!==chrome.runtime.id||message?.namespace!=='orna-test-reader')return false;
    if(message.tabId===undefined?document.visibilityState!=='visible':message.tabId!==tabId)return false;
    const input=document.getElementById('page-number');
    const ready=document.getElementById('status').dataset.stage==='ready'&&!input.disabled;
    if(ready&&Number.isSafeInteger(message.goTo)&&message.goTo>0){
      input.value=String(message.goTo);
      input.dispatchEvent(new Event('change',{bubbles:true}));
    }
    const page=Number(input.value);
    const canvas=document.querySelector('.pdf-page[data-page="'+page+'"][data-rendered="true"] canvas');
    const bounds=canvas?.getBoundingClientRect();
    const rendered=Boolean(canvas?.width&&canvas.height&&bounds.bottom>0&&bounds.top<innerHeight);
    const tracked=!document.getElementById('selection-highlight').hidden;
    const state={page,ready,rendered,tracked};
    if(message.fixturePage){
      // Check the synthetic page label locally. Never forward document text.
      const layer=canvas?.closest('.pdf-page')?.querySelector('.textLayer');
      state.fixturePage=layer?.textContent.trim()==='Test page '+page?page:null;
      state.timeOrigin=performance.timeOrigin;
    }
    reply({...state,...(message.archive?{archive}:{})});
    return false;
  });
}

// Redirect just the two imports, including in a minified acceptance build.
// Observe the return values without another getStreamInfo() or fetch().
export async function installReaderProbe(payload){
  const dir=join(payload,'src/reader'),entry=join(dir,'entry.mjs');
  let source=await readFile(entry,'utf8');
  if(source.includes('./_test-reader.mjs'))return;
  // New payloads may resolve bytes without reading a download. Older
  // upgrade fixtures still expose only the stream reader.
  const cached=source.includes('./pdf-cache.mjs');
  const module=cached?'pdf-cache':'loading',method=cached?'readCachedPdf':'readReaderBytes';
  for(const name of ['mime',module]){
    const path='./'+name+'.mjs';
    if(!source.includes(path))throw Error('Missing Reader probe import: '+path);
    source=source.replace(path,'./_test-reader.mjs');
  }
  await writeFile(join(dir,'_test-reader.mjs'),`
export * from './mime.mjs';
export * from './${module}.mjs';
import {pdfStream as stream} from './mime.mjs';
import {${method} as read} from './${module}.mjs';
import {cloudReaderPath} from '../core.mjs';
${probeReader.toString()}
let streamTabId;
export async function pdfStream(...args){
  const info=await stream(...args);
  streamTabId=info.tabId;
  return info;
}
export async function ${method}(source,...args){
  const result=await read(source,...args);
  await probeReader(streamTabId,${cached?'source.cloudKey?result.bytes:null':'cloudReaderPath(source.url)?result:null'});
  return result;
}
`);
  await writeFile(entry,source);
}
