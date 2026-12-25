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
import {mimeApi,pdfStream,streamAnchor} from './mime.mjs';
import {normalizePdfUrl} from '../core.mjs';
import {LANGUAGE_KEY,resolveLanguage,setLocale,localizeStatic,t} from '../i18n.mjs';
import {DEEPSEEK_ORIGIN} from './ai-transport.mjs';
import {chatSource} from './chat-context.mjs';
import {chatCompletion} from './chat-client.mjs';
const status=document.getElementById('status');
const direct=parseDirectReader(location.href,chrome.runtime.getURL('src/reader/reader.html'));
const abort=new AbortController(),activity=new AbortController();
let session,view,record,accessId,monitor,libraryLease,openingAnchor,stream,byteLength;
let closing=false,painted=false;
const loading=installReaderLoading(document,t);
const authorize=()=>chrome.runtime.sendMessage({namespace:'orna-reader',type:'authorize'});
const command=(type,fields={})=>chrome.runtime.sendMessage({namespace:'weblibrary',type,accessId,...(stream?{sourceUrl:stream.source}:{}),...fields});
const observations=createReaderObservations({send:async sample=>{
  if(!record?.tracked)return;
  const result=await command('reader-progress',{...sample,recordId:record.recordId,createdAt:record.createdAt});
  if(!closing&&result?.ok&&result.tracked&&result.recordId===record?.recordId)openingAnchor?.confirmed?.();
  return result;
}});
function annotations(){
  if(!record?.tracked)return;
  return createAnnotationBridge({pdf:session.pdf,byteLength,recordId:record.recordId,createdAt:record.createdAt,accessId,command,signal:abort.signal});
}
function sampleActivity(){
  if(!painted||!record?.tracked)return;
  void listenForReadingSamples({browser:chrome,doc:document,signal:activity.signal,accessId,record,streamTabId:stream?.tabId}).catch(()=>{});
}
async function bindSavedRecord(){
  const next=await command('reader-state');
  if(closing||record?.tracked||!next?.ok||!next.tracked)return;
  record=next;
  document.title=readerDocumentTitle(stream.source,record.title);
  if(!view)return;
  openingAnchor=rememberAnchor();
  view.attachHighlights(annotations());
  sampleActivity();
  if(painted)openingAnchor?.painted?.();
  observations.capture(Number(document.getElementById('page-number').value));
}
function rememberAnchor(){
  try{return streamAnchor(stream.source,accessId,record,sessionStorage);}catch{return null;}
}
function listenForEnrollment(){
  function respond(message,sender,reply){
    if(sender.id!==chrome.runtime.id||message?.namespace!=='orna-reader'||message.tabId!==stream.tabId)return false;
    if(message.type==='mime-source'){
      const sourceUrl=normalizePdfUrl(stream.source,{allowSuffixlessOnline:true});
      if(sourceUrl)reply({tabId:stream.tabId,accessId,sourceUrl});
    }else if(message.type==='mime-binding'&&record?.tracked){
      reply({accessId,recordId:record.recordId,createdAt:record.createdAt});
    }else if(message.type==='mime-enrolled'){
      // Reply before requesting state. The worker serializes library writes.
      reply({accepted:true});
      if(!record?.tracked)void bindSavedRecord().catch(()=>{});
    }
    return false;
  }
  chrome.runtime.onMessage.addListener(respond);
  abort.signal.addEventListener('abort',()=>chrome.runtime.onMessage.removeListener(respond),{once:true});
}
function error(message,allowFallback=true){
  activity.abort();
  loading.error(message);
  status.querySelectorAll('button').forEach(button=>button.remove());
  if(!allowFallback)return;
  const addButton=(label,action)=>{
    const button=document.createElement('button');button.textContent=t(label);button.onclick=action;status.append(button);
  };
  if(stream){
    addButton('返回原生阅读器',async()=>{
      try{await mimeApi(chrome).abortAndFallbackToNativeHandler();}
      catch{loading.error(t('无法回退，请重新打开文档。'));}
    });
    return;
  }
  if(!record?.tracked)return;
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
addEventListener('pagehide',()=>{observations.close({flush:true});stop();},{once:true});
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
  if(!direct)stream=await pdfStream(chrome);
  const grant=await authorize().catch(()=>null);
  // A browser-provided PDF can be displayed even when account storage
  // is unavailable. A direct route always needs its original session.
  if(!grant?.allowed&&!stream)throw Error(t('Orna Reader 已关闭。'));
  if(grant?.allowed){
    accessId=grant.accessId;
    if(direct){
      libraryLease=await openApplicationLibrary(chrome.storage.local);
      if(libraryLease.accessId!==accessId)throw Error(t('Orna Reader 已关闭。'));
      libraryLease.onChanged.addListener(changes=>{if(changes.libraryReset)void checkAccess();});
    }
    const onStorage=(changes,area)=>{
      if(area==='local'&&(changes[ACCOUNT_KEY]||changes[ACCOUNT_EPOCH_KEY]))void checkAccess();
    };
    chrome.storage.onChanged.addListener(onStorage);
    abort.signal.addEventListener('abort',()=>chrome.storage.onChanged.removeListener(onStorage),{once:true});
    monitor=setInterval(()=>{void checkAccess();},30000);
    addEventListener('focus',()=>{void checkAccess();},{signal:abort.signal});
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden')observations.flush();},{signal:abort.signal});
    if(stream)listenForEnrollment();
    if(direct||normalizePdfUrl(stream.source,{allowSuffixlessOnline:true})){
      const state=await command('reader-state').catch(()=>null);
      if(!record?.tracked&&state?.ok&&state.tracked)record=state;
    }
  }
  abort.signal.throwIfAborted();
  if(!stream&&!record?.tracked)throw Error(t('无法读取 PDF。'));
  const title=readerDocumentTitle(stream?.source??record.downloadUrl??record.nativeUrl,record?.title);
  document.title=title;
  if(!stream&&!record.downloadUrl)throw Error(t('无法读取 PDF。'));
  loading.stage('download');
  const response=stream?await fetch(stream.streamUrl,{signal:abort.signal}):
    await fetch(record.downloadUrl,readerFetchOptions(record.sourceKind,abort.signal));
  const bytes=await readReaderBytes(response,{signal:abort.signal,onProgress:progress=>loading.stage('download',progress)});
  loading.stage('parse');
  abort.signal.throwIfAborted();
  const {getDocument,GlobalWorkerOptions,TextLayer}=await import('../../vendor/pdf.mjs');
  GlobalWorkerOptions.workerSrc=chrome.runtime.getURL('vendor/pdf.worker.mjs');
  byteLength=bytes.byteLength; // PDF.js transfers the buffer to its worker.
  session=await openReaderDocument(bytes,{getDocument,resourceUrl:path=>chrome.runtime.getURL(path),signal:abort.signal,onPassword:reason=>prompt(t(reason===2?'密码不正确，请重试。':'请输入 PDF 密码。'))});
  loading.stage('render');
  if(closing)throw Error(t('Orna Reader 已关闭。'));
  if(stream&&record?.tracked)openingAnchor=rememberAnchor();
  const source=openingAnchor?.source??stream?.source??location.href;
  if(direct)openingAnchor=createOpeningAnchor(source,session.pdf.numPages,record?.page);
  const chatUrl=stream?chatSource({sourceKind:'online',downloadUrl:normalizePdfUrl(stream.source,{allowSuffixlessOnline:true})}):chatSource(record);
  const requestPermission=()=>chrome.permissions.request({origins:[DEEPSEEK_ORIGIN]});
  const useAI=grant?.signedIn===true;
  document.getElementById('chat-toggle').hidden=!useAI;
  view=installReaderView({chat:useAI&&{url:chatUrl,requestPermission,complete:(messages,options)=>chatCompletion(messages,{...options,accessId})},
    pdf:session.pdf,highlights:annotations(),source,title,TextLayer,initialPalette:stored.readerPalette,initialPage:record?.page,
    targetLanguage,translate:useAI&&(async(text,target)=>{
      // Request only the fixed provider origin from the explicit button gesture.
      if(!await requestPermission())return {ok:false,error:'translation_permission'};
      return chrome.runtime.sendMessage({namespace:'orna-reader',type:'translate',accessId,text,target});
    }),openTranslationSettings:()=>chrome.tabs.create({url:'https://swordlab.dev/console/orna/reading/#ai-model'}),
    savePalette:readerPalette=>chrome.storage.local.set({readerPalette}),onPage:page=>{if(record?.tracked)observations.capture(page);},onFirstPaint(){
      loading.complete();
      painted=true;
      openingAnchor?.painted?.();
      sampleActivity();
    },onError:()=>error(t('此页面暂时无法渲染。'))});
  await view.ready;
}catch(e){if(!closing){stop();error(t(e?.message||'无法读取 PDF。'));}}
