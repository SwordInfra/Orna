import {openReaderDocument} from './document.mjs';
import {readReaderBytes,installReaderLoading} from './loading.mjs';
import {READER_PALETTES,normalizePalette,readerDocumentTitle} from './model.mjs';
import {installReaderView} from './view.mjs';
import {parseDirectReader} from './route.mjs';
import {cloudReaderPath} from '../core.mjs';
import {createReaderObservations} from './observations.mjs';
import {ACCOUNT_KEY,ACCOUNT_EPOCH_KEY} from '../account-client.mjs';
import {CLOUD_KEY} from '../cloud-progress.mjs';
import {LANGUAGE_KEY,resolveLanguage,setLocale,localizeStatic,t} from '../i18n.mjs';
const api=globalThis.browser?.mimeHandler??chrome.mimeHandler;
const status=document.getElementById('status');
const direct=parseDirectReader(location.href,chrome.runtime.getURL('src/reader/reader.html'));
const abort=new AbortController();
let session,view,info,accessId,monitor,recordId,closing=false;
const loading=installReaderLoading(document,t);
const authorize=()=>chrome.runtime.sendMessage({namespace:'orna-reader',type:'authorize'});
const command=(type,fields={})=>chrome.runtime.sendMessage({namespace:'weblibrary',type,accessId,source:info?.originalUrl,...fields});
const observations=createReaderObservations({send:async sample=>{
  const result=await command('reader-progress',{...sample,...(recordId?{recordId}:{})});
  if(result?.ok&&result.tracked&&result.recordId&&!recordId)recordId=result.recordId;
  return result;
}});
function error(message,allowFallback=true){
  loading.error(message);
  status.querySelector('button')?.remove();
  if(allowFallback&&!direct&&info&&api?.abortAndFallbackToNativeHandler){
    const button=document.createElement('button');button.textContent=t('返回原生阅读器');
    button.onclick=()=>api.abortAndFallbackToNativeHandler().catch(()=>{loading.error(t('无法回退，请重新打开文档。'));});
    status.append(button);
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
  stop();document.title='Orna Reader';document.getElementById('document-title').textContent='Orna Reader';error(t('Orna Reader 已关闭。'));
}
try{
  const stored=await chrome.storage.local.get([LANGUAGE_KEY,'readerPalette']);
  setLocale(resolveLanguage(stored[LANGUAGE_KEY],chrome.i18n.getUILanguage()));localizeStatic(document);
  const palette=normalizePalette(stored.readerPalette);document.documentElement.dataset.palette=palette;
  for(const [key,color] of Object.entries(READER_PALETTES[palette]))document.documentElement.style.setProperty('--'+key,color);
  loading.stage('opening');
  if(!direct){
    info=await api.getStreamInfo();
    if(info.embedded)throw Error(t('不支持内嵌 PDF。'));
    const title=readerDocumentTitle(info.originalUrl);
    document.title=title;document.getElementById('document-title').textContent=title;
  }
  const grant=await authorize();
  if(!grant?.allowed){
    // Before consuming any bytes, return denied navigation to the native reader.
    if(!direct)await api.abortAndFallbackToNativeHandler();
    throw Error(t('Orna Reader 已关闭。'));
  }
  accessId=grant.accessId;
  const onStorage=(changes,area)=>{if(area==='local'&&Object.keys(changes).some(key=>key===ACCOUNT_KEY||key===ACCOUNT_EPOCH_KEY||key.endsWith(':'+CLOUD_KEY)))void checkAccess();};
  chrome.storage.onChanged.addListener(onStorage);
  monitor=setInterval(()=>{void checkAccess();},30000);
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')observations.flush();},{signal:abort.signal});
  addEventListener('pagehide',()=>{chrome.storage.onChanged.removeListener(onStorage);observations.close({flush:true});stop();},{once:true});
  let record;
  if(direct||cloudReaderPath(info.originalUrl)){
    record=await command('reader-state');
    if(record?.redirected){stop();throw Error(t('正在打开 PDF…'));}
    if(direct&&(!record?.ok||!record.tracked||!record.downloadUrl))throw Error(t('无法读取 PDF。'));
  }
  if(direct){
    const title=readerDocumentTitle(record.downloadUrl,record.title);
    document.title=title;document.getElementById('document-title').textContent=title;
  }
  // Never refetch arbitrary MIME sources. The explicit cloud route receives a
  // fresh, scoped R2 URL from the existing authorized PDF service only.
  loading.stage('download');
  const response=direct?await fetch(record.downloadUrl,{signal:abort.signal,credentials:'omit',redirect:'error',cache:'no-store'}):
    await fetch(info.streamUrl,{signal:abort.signal});
  const bytes=await readReaderBytes(response,{signal:abort.signal,onProgress:progress=>loading.stage('download',progress)});
  loading.stage('parse');
  abort.signal.throwIfAborted();
  const {getDocument,GlobalWorkerOptions,TextLayer}=await import('../../vendor/pdf.mjs');
  GlobalWorkerOptions.workerSrc=chrome.runtime.getURL('vendor/pdf.worker.mjs');
  const source=direct?location.href:info.originalUrl;
  session=await openReaderDocument(bytes,{getDocument,resourceUrl:path=>chrome.runtime.getURL(path),signal:abort.signal,onPassword:reason=>prompt(t(reason===2?'密码不正确，请重试。':'请输入 PDF 密码。'))});
  loading.stage('render');
  if(!record?.ok)record=await command('reader-state').catch(()=>null);
  if(closing)throw Error(t('Orna Reader 已关闭。'));
  recordId=record?.recordId;
  view=installReaderView({pdf:session.pdf,source,title:readerDocumentTitle(direct?record.downloadUrl:source,record?.title),TextLayer,initialPalette:stored.readerPalette,initialPage:record?.page,
    savePalette:readerPalette=>chrome.storage.local.set({readerPalette}),onPage:observations.capture,onFirstPaint:loading.complete,onError:()=>error(t('此页面暂时无法渲染。'))});
  await view.ready;
}catch(e){if(!closing){stop();error(t(e?.message||'无法读取 PDF。'));}}
// Also clean up a load that failed before the account monitor was attached.
addEventListener('pagehide',()=>{observations.close({flush:true});stop();},{once:true});
