import {parser,disposeParser} from './parser.mjs';
import {listenForReadingSamples} from './activity.mjs';
import {openReaderDocument} from './document.mjs';
import {readCachedPdf} from './pdf-cache.mjs';
import {openCloudRanges} from './range-source.mjs';
import {connectCache,receiveCachedPdf} from './cache-transfer.mjs';
import {openingCanvas} from './opening-canvas.mjs';
import {readReaderBytes,installReaderLoading} from './loading.mjs';
import {READER_PALETTES,normalizePalette,readerDocumentTitle} from './model.mjs';
import {createAnnotationBridge} from './annotation-bridge.mjs';
import {installReaderView} from './view.mjs';
import {cloudReaderKey} from './route.mjs';
import {createReaderObservations} from './observations.mjs';
import {ACCOUNT_KEY,ACCOUNT_EPOCH_KEY} from '../account-client.mjs';
import {openApplicationLibrary} from '../application-library.mjs';
import {bookKey} from '../record-store.mjs';
import {createReaderTabTitle} from './tab-title.mjs';
import {mimeApi,pdfStream,streamAnchor} from './mime.mjs';
import {cloudReaderPath,normalizePdfUrl} from '../core.mjs';
import {LANGUAGE_KEY,resolveLanguage,setLocale,localizeStatic,t} from '../i18n.mjs';
import {DEEPSEEK_ORIGIN} from './ai-transport.mjs';
import {chatSource} from './chat-context.mjs';
const status=document.getElementById('status');
const abort=new AbortController(),activity=new AbortController();
let session,view,record,accessId,monitor,libraryLease,openingAnchor,stream,cloudSource,byteLength,setTitle;
let closing=false,painted=false,opening;
const loading=installReaderLoading(document,t);
const authorize=()=>chrome.runtime.sendMessage({namespace:'orna-reader',type:'authorize'});
const command=(type,fields={})=>chrome.runtime.sendMessage({namespace:'weblibrary',type,...fields,accessId,sourceUrl:stream.source});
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
function reportVisit(){
  if(!cloudSource||!painted||!record?.tracked||activity.signal.aborted||document.visibilityState!=='visible')return;
  void command('reader-painted',{recordId:record.recordId,createdAt:record.createdAt}).catch(()=>{});
}
function sampleActivity(){
  if(!painted||!record?.tracked)return;
  listenForReadingSamples({browser:chrome,doc:document,signal:activity.signal,accessId,record,streamTabId:stream.tabId});
}
function matchesRecord(book){
  return book?.tracked&&book.id===record.recordId&&(book.firstOpenedAt??0)===record.createdAt&&
    book.kind!=='web'&&(cloudSource||book.url===normalizePdfUrl(stream.source,{allowSuffixlessOnline:true}));
}
async function currentRecord(){
  if(closing||!record?.tracked||libraryLease?.accessId!==accessId)return false;
  const key=bookKey(record.recordId);
  return matchesRecord((await libraryLease.get(key))[key]);
}
async function followBookTitle(){
  const lease=libraryLease??await openApplicationLibrary(chrome.storage.local);
  if(closing||lease.accessId!==accessId){
    lease.dispose();
    if(!closing)await checkAccess();
    return;
  }
  libraryLease=lease;
  const key=bookKey(record.recordId);
  let version=0;
  async function refresh(){
    const current=++version,book=(await lease.get(key))[key];
    if(closing||version!==current)return;
    const title=readerDocumentTitle(cloudSource?'':stream.source,matchesRecord(book)?book.title:undefined);
    if(document.title!==title)setTitle(title);
  }
  // A notification is only an invalidation. Read the committed name from
  // the same account and record, without reopening or signing the PDF.
  lease.onChanged.addListener(changes=>{
    const {oldValue,newValue}=changes[key]??{};
    if(changes.libraryReset||oldValue?.title!==newValue?.title||oldValue?.firstOpenedAt!==newValue?.firstOpenedAt)
      void refresh().catch(()=>{});
  });
  await refresh();
}
async function bindSavedRecord(){
  const next=await command('reader-state');
  if(closing||record?.tracked||!next?.ok||!next.tracked)return;
  record=next;
  setTitle(readerDocumentTitle(stream.source,record.title));
  if(!view)return;
  void followBookTitle().catch(()=>{});
  openingAnchor=rememberAnchor();
  if(painted){
    view.attachHighlights(annotations());
    sampleActivity();
    openingAnchor?.painted?.();
  }
  observations.capture(Number(document.getElementById('page-number').value));
}
function rememberAnchor(){
  try{return streamAnchor(stream.source,accessId,record,sessionStorage);}catch{return null;}
}
function matchesCloudDownload(url,key){
  const path=cloudReaderPath(url);
  // The worker validates the signed URL. Bind its ticket or R2 object to
  // this exact document before requesting bytes, excluding the lock page.
  return path==='/api/orna/v1/pdf/'+key+'/content'||path?.startsWith('https://')&&path.split('/').at(-3)===key;
}
function listenForEnrollment(){
  function respond(message,sender,reply){
    if(sender.id!==chrome.runtime.id||message?.namespace!=='orna-reader'||message.tabId!==stream.tabId)return false;
    if(message.type==='mime-binding'&&record?.tracked){
      reply({accessId,recordId:record.recordId,createdAt:record.createdAt});
    }else if(!cloudSource&&message.type==='mime-source'){
      const sourceUrl=normalizePdfUrl(stream.source,{allowSuffixlessOnline:true});
      if(sourceUrl)reply({tabId:stream.tabId,accessId,sourceUrl});
    }else if(!cloudSource&&message.type==='mime-enrolled'){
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
  if(!allowFallback||!stream||cloudSource)return;
  const button=document.createElement('button');
  button.textContent=t('返回原生阅读器');
  button.onclick=async()=>{
    try{await mimeApi(chrome).abortAndFallbackToNativeHandler();}
    catch{loading.error(t('无法回退，请重新打开文档。'));}
  };
  status.append(button);
}
function stop(){
  if(closing)return;closing=true;
  activity.abort();
  clearInterval(monitor);libraryLease?.dispose();observations.close();view?.close();abort.abort();
  // A caller-supplied PDFWorker is not owned by the loading task. Wait for
  // its transport to shut down even if pagehide interrupted getDocument.
  void Promise.resolve(opening).then(doc=>doc?.close()).catch(()=>{}).finally(disposeParser);
}
async function checkAccess(){
  const grant=await authorize().catch(()=>null);
  if(grant?.allowed&&grant.accessId===accessId&&(!cloudSource||grant.signedIn))return;
  stop();setTitle();record=null;error(t('Orna Reader 已关闭。'),false);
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
  // Start the session and book checks while the tab fragment, language and
  // palette resolve. Never forward the browser's one-use stream URL.
  let permission,leaseReady,connection;
  function prepareSource(sourceUrl){
    abort.signal.throwIfAborted();
    if(!cloudReaderKey(sourceUrl)){
      permission=authorize().catch(()=>null);
      return;
    }
    connection=connectCache();
    if(connection)abort.signal.addEventListener('abort',()=>connection.port.close(),{once:true});
    permission=chrome.runtime.sendMessage({namespace:'weblibrary',type:'reader-open',sourceUrl,cacheNonce:connection?.nonce}).catch(()=>null);
    leaseReady=openApplicationLibrary(chrome.storage.local).then(lease=>{
      if(closing)lease.dispose();
      else libraryLease=lease;
    }).catch(()=>{});
  }
  const [stored,sourceInfo]=await Promise.all([
    chrome.storage.local.get([LANGUAGE_KEY,'readerPalette']),pdfStream(chrome,prepareSource)
  ]);
  targetLanguage??=languageFor(stored[LANGUAGE_KEY]);
  setLocale(targetLanguage);localizeStatic(document);
  const palette=normalizePalette(stored.readerPalette);document.documentElement.dataset.palette=palette;
  for(const [key,color] of Object.entries(READER_PALETTES[palette]))document.documentElement.style.setProperty('--'+key,color);
  loading.stage('opening');
  stream=sourceInfo;
  setTitle=createReaderTabTitle(chrome,document,stream,abort.signal);
  cloudSource=Boolean(cloudReaderPath(stream.source));
  const key=cloudReaderKey(stream.source);
  if(cloudSource&&!key)throw Error(t('无法读取 PDF。'));
  // The cloud entry stream is only a lock notice. Never render or replay it
  // in place of the private document, even if the account cannot be opened.
  const reply=await permission;
  if(connection&&connection.nonce!==reply?.cacheTicket)connection.port.close();
  abort.signal.throwIfAborted();
  const grant=cloudSource?reply?.grant:reply;
  const authorized=grant?.allowed&&typeof grant.accessId==='string'&&grant.accessId.length>0;
  if(cloudSource&&(!authorized||grant.signedIn!==true))throw Error(t('Orna Reader 已关闭。'));
  let downloadUrl,cacheTicket;
  if(authorized){
    accessId=grant.accessId;
    if(cloudSource){
      await leaseReady;
      abort.signal.throwIfAborted();
      if(libraryLease?.accessId!==accessId)throw Error(t('Orna Reader 已关闭。'));
      libraryLease.onChanged.addListener(changes=>{if(changes.libraryReset)void checkAccess();});
    }
    const onStorage=(changes,area)=>{
      if(area==='local'&&(changes[ACCOUNT_KEY]||changes[ACCOUNT_EPOCH_KEY]))void checkAccess();
    };
    chrome.storage.onChanged.addListener(onStorage);
    abort.signal.addEventListener('abort',()=>chrome.storage.onChanged.removeListener(onStorage),{once:true});
    monitor=setInterval(()=>{void checkAccess();},30000);
    addEventListener('focus',()=>{void checkAccess();},{signal:abort.signal});
    document.addEventListener('visibilitychange',()=>{
      if(document.visibilityState==='hidden')observations.flush();
      else reportVisit();
    },{signal:abort.signal});
    listenForEnrollment();
    if(cloudSource||normalizePdfUrl(stream.source,{allowSuffixlessOnline:true})){
      const state=cloudSource?reply:await command('reader-state').catch(()=>null);
      if(!record?.tracked&&state?.ok&&state.tracked){
        ({downloadUrl,cacheTicket}=state);
        const {recordId,createdAt,page,title,sourceKind,cacheVersion}=state;
        record={tracked:true,recordId,createdAt,page,title,sourceKind,cacheVersion};
      }
    }
  }
  abort.signal.throwIfAborted();
  if(cloudSource&&(record?.sourceKind!=='cloud'||!matchesCloudDownload(downloadUrl,key)))throw Error(t('无法读取 PDF。'));
  setTitle(readerDocumentTitle(cloudSource?'':stream.source,record?.title));
  loading.stage('download');
  if(!cloudSource&&record?.tracked&&stream.etag)
    libraryLease=await openApplicationLibrary(chrome.storage.local).catch(()=>null);
  async function takePrepared(){
    const bytes=await receiveCachedPdf(connection?.nonce===cacheTicket?connection:cacheTicket,abort.signal);
    if(bytes!==undefined)return bytes;
    // No verified reply (expired ticket, worker restart or lost port).
    // Recheck the route and grant before retrying locally or downloading.
    await renewGrant();
  }
  async function renewGrant(objectPath){
    abort.signal.throwIfAborted();
    const fresh=await command('reader-state');
    abort.signal.throwIfAborted();
    if(!fresh?.ok||!fresh.tracked||fresh.recordId!==record.recordId||fresh.createdAt!==record.createdAt||
       fresh.sourceKind!=='cloud'||fresh.cacheVersion!==record.cacheVersion||!matchesCloudDownload(fresh.downloadUrl,key)||
       objectPath&&cloudReaderPath(fresh.downloadUrl)!==objectPath)
      throw Error(t('无法读取 PDF。'));
    downloadUrl=fresh.downloadUrl;
  }
  const onProgress=progress=>loading.stage('download',progress);
  // Only a reusable object grant can serve independent byte ranges. The
  // provider ticket and the browser's MIME stream are consumed exactly once.
  function objectPath(){
    const path=cloudSource&&cloudReaderPath(downloadUrl);
    return path&&path.startsWith('https://')?path:null;
  }
  function ranges(cached){
    const path=objectPath();
    if(path)return openCloudRanges({cached,getUrl:()=>downloadUrl,renew:()=>renewGrant(path),
      current:currentRecord,signal:abort.signal,onProgress});
  }
  const {bytes,hit,save}=await readCachedPdf({accessId,record:libraryLease?.accessId===accessId?record:null,
    prepared:cacheTicket&&record?.cacheVersion?takePrepared:undefined,
    resume:ranges,
    stream,cloudKey:key,signal:abort.signal,current:currentRecord,async download(){
      if(objectPath())return ranges();
      if(cacheTicket&&!await currentRecord())throw Error(t('无法读取 PDF。'));
      const response=cloudSource?
        await fetch(downloadUrl,{signal:abort.signal,credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer'}):
        await fetch(stream.streamUrl,{signal:abort.signal});
      return readReaderBytes(response,{signal:abort.signal,onProgress});
    }});
  // Release the browser's single-use stream without replaying the source.
  if(hit&&!cloudSource)void fetch(stream.streamUrl,{signal:abort.signal}).then(r=>r.body?.cancel()).catch(()=>{});
  loading.stage('parse');
  abort.signal.throwIfAborted();
  const {getDocument,TextLayer,PDFDataRangeTransport}=await parser;
  byteLength=bytes.byteLength??bytes.length; // Fingerprint the document, not just its first block.
  let passwordRequested=false;
  opening=openReaderDocument(bytes,{getDocument,PDFDataRangeTransport,abortPendingRange:disposeParser,
    onRangeError(){
      if(closing)return;
      stop();setTitle();error(t('无法读取 PDF。'),false);
    },
    resourceUrl:path=>chrome.runtime.getURL(path),signal:abort.signal,onPassword:reason=>{
    passwordRequested=true;
    return prompt(t(reason===2?'密码不正确，请重试。':'请输入 PDF 密码。'));
  }});
  session=await opening;
  loading.stage('render');
  if(closing)throw Error(t('Orna Reader 已关闭。'));
  if(record?.tracked){
    openingAnchor=rememberAnchor();
    void followBookTitle().catch(()=>{});
  }
  const source=openingAnchor?.source??stream.source;
  const chatUrl=cloudSource?'':chatSource({sourceKind:'online',downloadUrl:normalizePdfUrl(stream.source,{allowSuffixlessOnline:true})});
  const requestPermission=()=>chrome.permissions.request({origins:[DEEPSEEK_ORIGIN]});
  const useAI=authorized&&grant.signedIn===true;
  const canvasCache=hit&&!passwordRequested&&palette==='original'?openingCanvas(connection?.canvas,session.pdf,abort.signal):undefined;
  if(!canvasCache&&connection?.canvas){
    connection.canvas.reply.close();
    connection.canvas=null;
  }
  document.getElementById('chat-toggle').hidden=!useAI;
  view=installReaderView({chat:useAI&&{url:chatUrl,requestPermission,complete:async(messages,options)=>{
      const {chatCompletion}=await import('./chat-client.mjs');
      return chatCompletion(messages,{...options,accessId});
    }},
    pdf:session.pdf,source,title:document.title,TextLayer,initialPalette:stored.readerPalette,initialPage:record?.page,canvasCache,
    targetLanguage,translate:useAI&&(async(text,target)=>{
      // Request only the fixed provider origin from the explicit button gesture.
      if(!await requestPermission())return {ok:false,error:'translation_permission'};
      return chrome.runtime.sendMessage({namespace:'orna-reader',type:'translate',accessId,text,target});
    }),openTranslationSettings:()=>chrome.tabs.create({url:'https://swordlab.dev/console/orna/reading/#ai-model'}),
    savePalette:readerPalette=>chrome.storage.local.set({readerPalette}),onPage:page=>{if(record?.tracked)observations.capture(page);},onFirstPaint(){
      loading.complete();
    },onPresented(){
      if(closing)return;
      painted=true;
      for(const sheet of document.querySelectorAll('link[media="not all"]'))sheet.media='all';
      reportVisit();
      view.attachHighlights(annotations());
      void save?.();
      openingAnchor?.painted?.();
      sampleActivity();
    },onError:()=>error(t('此页面暂时无法渲染。'))});
  await view.ready;
}catch(e){
  if(!closing){
    stop();
    if(record?.tracked)setTitle();
    error(t(cloudSource?'无法读取 PDF。':e?.message||'无法读取 PDF。'));
  }
}
