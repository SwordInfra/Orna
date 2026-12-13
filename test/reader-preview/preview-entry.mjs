// Isolated, unsigned QA-only extension; never included in production payload.
import {getDocument,GlobalWorkerOptions,TextLayer} from '../../vendor/pdf.mjs';
import {openReaderDocument} from './document.mjs';
import {installReaderView} from './view.mjs';

const api=globalThis.browser?.mimeHandler??chrome.mimeHandler;
const status=document.getElementById('status');
const abort=new AbortController();
let session,view;
GlobalWorkerOptions.workerSrc=chrome.runtime.getURL('vendor/pdf.worker.mjs');
function error(message){
  status.hidden=false;status.textContent=message;
  if(api?.abortAndFallbackToNativeHandler){
    const button=document.createElement('button');button.textContent='返回原生阅读器';
    button.onclick=()=>api.abortAndFallbackToNativeHandler().catch(()=>{status.textContent='无法回退，请重新打开文档。';});
    status.append(document.createElement('br'),button);
  }
}
try{
  const info=await api.getStreamInfo();
  if(info.embedded)throw Error('不支持内嵌 PDF');
  const response=await fetch(info.streamUrl,{signal:abort.signal});
  if(!response.ok)throw Error('无法读取 PDF');
  // Preview cap protects the browser; production large-file policy is pending.
  const limit=128*1024*1024;
  if(Number(response.headers.get('content-length')||0)>limit)throw Error('测试版暂支持 128 MiB 以内的 PDF');
  const reader=response.body.getReader(),chunks=[];let total=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>limit)throw Error('测试版暂支持 128 MiB 以内的 PDF');chunks.push(value);}}
  finally{await reader.cancel().catch(()=>{});}
  const bytes=new Uint8Array(total);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}chunks.length=0;
  const source=info.originalUrl;let title='PDF';
  try{title=decodeURIComponent(new URL(source).pathname.split('/').pop()||'PDF');}catch{}
  const stored=await chrome.storage.local.get('readerPalette');
  session=await openReaderDocument(bytes,{getDocument,resourceUrl:path=>chrome.runtime.getURL(path),signal:abort.signal,onPassword:reason=>prompt(reason===2?'密码不正确，请重试':'请输入 PDF 密码')});
  view=installReaderView({pdf:session.pdf,source,title,TextLayer,initialPalette:stored.readerPalette,
    savePalette:readerPalette=>chrome.storage.local.set({readerPalette}),onError:()=>error('此页面暂时无法渲染。')});
  await view.ready;
}catch(e){error(e?.message||'无法打开 PDF');}
addEventListener('pagehide',()=>{view?.close();abort.abort();void session?.close().catch(()=>{});},{once:true});
