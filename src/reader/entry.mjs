import {getDocument,GlobalWorkerOptions,TextLayer} from '../../vendor/pdf.mjs';
import {openReaderDocument} from './document.mjs';
import {installReaderView} from './view.mjs';
import {createReaderObservations} from './observations.mjs';
import {ACCOUNT_KEY,ACCOUNT_EPOCH_KEY} from '../account-client.mjs';
import {CLOUD_KEY} from '../cloud-progress.mjs';
import {LANGUAGE_KEY,resolveLanguage,setLocale,localizeStatic,t} from '../i18n.mjs';
const api=globalThis.browser?.mimeHandler??chrome.mimeHandler;
const status=document.getElementById('status');
const abort=new AbortController();
let session,view,info,accessId,monitor,recordId,closing=false;
GlobalWorkerOptions.workerSrc=chrome.runtime.getURL('vendor/pdf.worker.mjs');
const authorize=()=>chrome.runtime.sendMessage({namespace:'orna-reader',type:'authorize'});
const command=(type,fields={})=>chrome.runtime.sendMessage({namespace:'weblibrary',type,accessId,source:info?.originalUrl,...fields});
const observations=createReaderObservations({send:async sample=>{
  const result=await command('reader-progress',{...sample,...(recordId?{recordId}:{})});
  if(result?.ok&&result.tracked&&result.recordId&&!recordId)recordId=result.recordId;
  return result;
}});
function error(message,allowFallback=true){
  status.hidden=false;status.textContent=message;
  if(allowFallback&&info&&api?.abortAndFallbackToNativeHandler){
    const button=document.createElement('button');button.textContent=t('返回原生阅读器');
    button.onclick=()=>api.abortAndFallbackToNativeHandler().catch(()=>{status.textContent=t('无法回退，请重新打开文档。');});
    status.append(document.createElement('br'),button);
  }
}
function stop(){
  if(closing)return;closing=true;
  clearInterval(monitor);observations.close();view?.close();abort.abort();
  void session?.close().catch(()=>{});
}
async function checkAccess(){
  if(closing)return;
  const grant=await authorize().catch(()=>null);
  if(grant?.allowed&&grant.accessId===accessId)return;
  stop();error(t('Orna Reader 已关闭。'));
}
try{
  const stored=await chrome.storage.local.get([LANGUAGE_KEY,'readerPalette']);
  setLocale(resolveLanguage(stored[LANGUAGE_KEY],chrome.i18n.getUILanguage()));localizeStatic(document);
  info=await api.getStreamInfo();
  if(info.embedded)throw Error(t('不支持内嵌 PDF。'));
  const grant=await authorize();
  if(!grant?.allowed){
    // Before consuming any bytes, return denied navigation to the native reader.
    await api.abortAndFallbackToNativeHandler();
    throw Error(t('Orna Reader 已关闭。'));
  }
  accessId=grant.accessId;
  const onStorage=(changes,area)=>{if(area==='local'&&Object.keys(changes).some(key=>key===ACCOUNT_KEY||key===ACCOUNT_EPOCH_KEY||key.endsWith(':'+CLOUD_KEY)))void checkAccess();};
  chrome.storage.onChanged.addListener(onStorage);
  monitor=setInterval(()=>{void checkAccess();},30000);
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')observations.flush();},{signal:abort.signal});
  addEventListener('pagehide',()=>{chrome.storage.onChanged.removeListener(onStorage);observations.close({flush:true});stop();},{once:true});
  const response=await fetch(info.streamUrl,{signal:abort.signal});
  if(!response.ok)throw Error(t('无法读取 PDF。'));
  // Bounded buffer policy until the long-document performance gate is complete.
  const limit=128*1024*1024;
  if(Number(response.headers.get('content-length')||0)>limit)throw Error(t('暂不支持超过 128 MiB 的 PDF。'));
  const reader=response.body.getReader(),chunks=[];let total=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;total+=value.byteLength;if(total>limit)throw Error(t('暂不支持超过 128 MiB 的 PDF。'));chunks.push(value);}}
  finally{await reader.cancel().catch(()=>{});}
  const bytes=new Uint8Array(total);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.byteLength;}chunks.length=0;
  const source=info.originalUrl;let title='PDF';
  try{title=decodeURIComponent(new URL(source).pathname.split('/').pop()||'PDF');}catch{}
  session=await openReaderDocument(bytes,{getDocument,resourceUrl:path=>chrome.runtime.getURL(path),signal:abort.signal,onPassword:reason=>prompt(t(reason===2?'密码不正确，请重试。':'请输入 PDF 密码。'))});
  const record=await command('reader-state').catch(()=>null);
  if(closing)throw Error(t('Orna Reader 已关闭。'));
  recordId=record?.recordId;
  view=installReaderView({pdf:session.pdf,source,title:record?.title||title,TextLayer,initialPalette:stored.readerPalette,initialPage:record?.page,
    savePalette:readerPalette=>chrome.storage.local.set({readerPalette}),onPage:observations.capture,onError:()=>error(t('此页面暂时无法渲染。'))});
  await view.ready;
}catch(e){if(!closing)error(e?.message||t('无法读取 PDF。'));}
// Also clean up a load that failed before the account monitor was attached.
addEventListener('pagehide',()=>{observations.close({flush:true});stop();},{once:true});
