import {listenForReadingSamples} from './activity.mjs';
import {openReaderDocument} from './document.mjs';
import {readReaderBytes,installReaderLoading} from './loading.mjs';
import {READER_PALETTES,normalizePalette,readerDocumentTitle} from './model.mjs';
import {createAnnotationBridge} from './annotation-bridge.mjs';
import {installReaderView} from './view.mjs';
import {parseDirectReader} from './route.mjs';
import {readerFetchOptions} from './source.mjs';
import {createOpeningAnchor,createReaderObservations} from './observations.mjs';
import {ACCOUNT_KEY,ACCOUNT_EPOCH_KEY} from '../account-client.mjs';
import {openApplicationLibrary} from '../application-library.mjs';
import {CLOUD_KEY} from '../cloud-progress.mjs';
import {LANGUAGE_KEY,resolveLanguage,setLocale,localizeStatic,t} from '../i18n.mjs';
import {DEEPSEEK_ORIGIN} from './ai-transport.mjs';
import {chatSource} from './chat-context.mjs';
import {chatCompletion} from './chat-client.mjs';
const status=document.getElementById('status');
const direct=parseDirectReader(location.href,chrome.runtime.getURL('src/reader/reader.html'));
const abort=new AbortController(),activity=new AbortController();
let session,view,record,accessId,monitor,recordId,libraryLease,openingAnchor,closing=false;
const loading=installReaderLoading(document,t);
const authorize=()=>chrome.runtime.sendMessage({namespace:'orna-reader',type:'authorize'});
const command=(type,fields={})=>chrome.runtime.sendMessage({namespace:'weblibrary',type,accessId,...fields});
const observations=createReaderObservations({send:async sample=>{
  const result=await command('reader-progress',{...sample,...(recordId?{recordId}:{})});
  if(!closing&&result?.ok&&result.tracked&&result.recordId){
    recordId??=result.recordId;
    if(result.recordId===recordId)openingAnchor?.confirmed();
  }
  return result;
}});
function error(message,allowFallback=true){
  activity.abort();
  loading.error(message);
  status.querySelectorAll('button').forEach(button=>button.remove());
  if(!allowFallback||!record?.tracked)return;
  const addButton=(label,action)=>{
    const button=document.createElement('button');button.textContent=t(label);button.onclick=action;status.append(button);
  };
  if(record.permissionOrigin){
    addButton('允许访问 PDF',async()=>{
      try{if(await chrome.permissions.request({origins:[record.permissionOrigin]}))location.reload();}
      catch{loading.error(t('无法读取 PDF。'));}
    });
  }
  if(record.nativeUrl){
    addButton('返回原生阅读器',async()=>{
      // Revalidate the route and record before navigating to a fresh source.
      try{
        const latest=await command('reader-state');
        if(!latest?.ok||!latest.tracked||!latest.nativeUrl)throw Error();
        const target=new URL(latest.nativeUrl),page=Number(document.getElementById('page-number').value);
        if(view&&Number.isSafeInteger(page)&&page>0)target.hash='page='+page;
        else if(location.hash)target.hash=location.hash;
        location.replace(target.href);
      }catch{loading.error(t('无法回退，请重新打开文档。'));}
    });
  }
}
function stop(){
  if(closing)return;closing=true;
  activity.abort();
  clearInterval(monitor);libraryLease?.dispose();observations.close();view?.close();abort.abort();
  void session?.close().catch(()=>{});
}
async function checkAccess(){
  const grant=await authorize().catch(()=>null);
  if(grant?.allowed&&grant.accessId===accessId)return;
  stop();document.title='Orna Reader';record=null;error(t('Orna Reader 已关闭。'),false);
}
try{
  // Track language changes even while the PDF is opening. Changing the target
  // must not reload the document or run UI localization on its text layer.
  let targetLanguage;
  const languageFor=choice=>resolveLanguage(choice,chrome.i18n.getUILanguage());
  const onLanguage=(changes,area)=>{
    if(area!=='local'||!Object.hasOwn(changes,LANGUAGE_KEY))return;
    targetLanguage=languageFor(changes[LANGUAGE_KEY].newValue);
    view?.setTargetLanguage(targetLanguage);
  };
  chrome.storage.onChanged.addListener(onLanguage);
  abort.signal.addEventListener('abort',()=>chrome.storage.onChanged.removeListener(onLanguage),{once:true});
  const stored=await chrome.storage.local.get([LANGUAGE_KEY,'readerPalette']);
  targetLanguage??=languageFor(stored[LANGUAGE_KEY]);
  setLocale(targetLanguage);localizeStatic(document);
  const palette=normalizePalette(stored.readerPalette);document.documentElement.dataset.palette=palette;
  for(const [key,color] of Object.entries(READER_PALETTES[palette]))document.documentElement.style.setProperty('--'+key,color);
  loading.stage('opening');
  if(!direct)throw Error(t('无法读取 PDF。'));
  const grant=await authorize();
  if(!grant?.allowed)throw Error(t('Orna Reader 已关闭。'));
  accessId=grant.accessId;
  libraryLease=await openApplicationLibrary(chrome.storage.local);
  if(libraryLease.accessId!==accessId)throw Error(t('Orna Reader 已关闭。'));
  libraryLease.onChanged.addListener(changes=>{
    if(changes.libraryReset||changes[CLOUD_KEY])void checkAccess();
  });
  // Revalidate after subscribing to avoid a missed change during startup.
  await checkAccess();
  if(closing)throw Error(t('Orna Reader 已关闭。'));
  const onStorage=(changes,area)=>{if(area==='local'&&Object.keys(changes).some(key=>key===ACCOUNT_KEY||key===ACCOUNT_EPOCH_KEY||key.endsWith(':'+CLOUD_KEY)))void checkAccess();};
  chrome.storage.onChanged.addListener(onStorage);
  monitor=setInterval(()=>{void checkAccess();},30000);
  addEventListener('focus',()=>{void checkAccess();},{signal:abort.signal});
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')observations.flush();},{signal:abort.signal});
  addEventListener('pagehide',()=>{chrome.storage.onChanged.removeListener(onStorage);observations.close({flush:true});stop();},{once:true});
  record=await command('reader-state');
  if(!record?.ok||!record.tracked)throw Error(t('无法读取 PDF。'));
  const title=readerDocumentTitle(record.downloadUrl??record.nativeUrl,record.title);
  document.title=title;
  if(!record.downloadUrl)throw Error(t('无法读取 PDF。'));
  loading.stage('download');
  const response=await fetch(record.downloadUrl,readerFetchOptions(record.sourceKind,abort.signal));
  const bytes=await readReaderBytes(response,{signal:abort.signal,onProgress:progress=>loading.stage('download',progress)});
  loading.stage('parse');
  abort.signal.throwIfAborted();
  const {getDocument,GlobalWorkerOptions,TextLayer}=await import('../../vendor/pdf.mjs');
  GlobalWorkerOptions.workerSrc=chrome.runtime.getURL('vendor/pdf.worker.mjs');
  const source=location.href;
  const byteLength=bytes.byteLength; // PDF.js transfers the buffer to its worker.
  session=await openReaderDocument(bytes,{getDocument,resourceUrl:path=>chrome.runtime.getURL(path),signal:abort.signal,onPassword:reason=>prompt(t(reason===2?'密码不正确，请重试。':'请输入 PDF 密码。'))});
  loading.stage('render');
  if(closing)throw Error(t('Orna Reader 已关闭。'));
  recordId=record?.recordId;
  openingAnchor=createOpeningAnchor(source,session.pdf.numPages,record?.page);
  const highlights=createAnnotationBridge({pdf:session.pdf,byteLength,recordId,createdAt:record.createdAt,accessId,command,signal:abort.signal});
  const requestPermission=()=>chrome.permissions.request({origins:[DEEPSEEK_ORIGIN]});
  view=installReaderView({chat:{url:chatSource(record),requestPermission,complete:chatCompletion},pdf:session.pdf,highlights,source,title:title,TextLayer,initialPalette:stored.readerPalette,initialPage:record?.page,
    targetLanguage,translate:async(text,target)=>{
      // Request only the fixed provider origin from the explicit button gesture.
      if(!await requestPermission())return {ok:false,error:'translation_permission'};
      return chrome.runtime.sendMessage({namespace:'orna-reader',type:'translate',text,target});
    },openTranslationSettings:()=>chrome.tabs.create({url:'https://swordlab.dev/console/orna/reading/#ai-model'}),
    savePalette:readerPalette=>chrome.storage.local.set({readerPalette}),onPage:observations.capture,onFirstPaint(){
      loading.complete();
      openingAnchor?.painted();
      void listenForReadingSamples({browser:chrome,doc:document,signal:activity.signal,accessId,record}).catch(()=>{});
    },onError:()=>error(t('此页面暂时无法渲染。'))});
  await view.ready;
}catch(e){if(!closing){stop();error(t(e?.message||'无法读取 PDF。'));}}
// Also clean up a load that failed before the account monitor was attached.
addEventListener('pagehide',()=>{observations.close({flush:true});stop();},{once:true});
