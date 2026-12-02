import {registerWebInstall} from './web-install.mjs';
import {hasFileSchemeAccess} from './browser/identity.mjs';
import {createRecordStore,BOOK_PREFIX} from './record-store.mjs';
import {createInstalledUpdateCheck} from './installed-update.mjs';
import {createNativeUpdateController} from './native-update.mjs';
import {createUpdateResume} from './update-resume.mjs';
import {createPdfStorage,PDF_STORAGE_KEY} from './cloud-pdf-storage.mjs';
import {createCloudPdfMetadata} from './cloud-pdf-metadata.mjs';
import {createCloudLibrary} from './cloud-library.mjs';
import {createCloudProgress,cloudPdfUrl,cloudLocalPdf,CLOUD_KEY,recordKey} from './cloud-progress.mjs';
import {createCloudStatus} from './cloud-status.mjs';
import {changedOnlineIds,createCloudLifecycle} from './cloud-lifecycle.mjs';
import {installAccountBackground} from './account-background.mjs';
import {ACCOUNT_KEY} from './account-client.mjs';
import {focusOpenRecord} from './open-record.mjs';
import {createPriorityQueue} from './priority-queue.mjs';
import {getBrowserAdapter} from './browser/index.mjs';
import {markImportedProgress,armRestore,readingUrl,sampleReaderDestination} from './native-progress.mjs';
import { openWelcomeOnInstall } from './welcome.mjs';
import { validateCategoryName, assertCategoryUnique, renameCategory, deleteCategory } from './category-management.mjs';
import { updateReadingStatus } from './reading-status.mjs';
/* Orna: opt-in reading metadata, native PDF page capture and approximate
   foreground time. Never intercept PDF rendering or auto-enroll new URLs. */
import {
  normalizePdfUrl, cloudReaderPath, matchTrackedPdfTab, describeRecordUrl, deriveRecordTitle, findTrackedRecord, recordKind, enrollBook, touchTrackedBook, addReadingSeconds, renameRecord
} from './core.mjs';
import { createBackup, mergeBackup } from './backup.mjs';
import { COVER_RENDERER_VERSION, shouldRecoverCover, missingCoverPageCount, needsSafariCoverRetry } from './cover-state.mjs';
import {createCoverWatchdog} from './cover-transfer.mjs';

registerWebInstall(chrome);

const DEFAULT_SHELF = 'reading';
const ALARM_NAME = 'reading-tick';
const checkInstalledUpdate=createInstalledUpdateCheck(chrome);
const UPDATE_ALARM='orna-installed-update';
const REMOTE_UPDATE_ALARM='orna-remote-update';
const updateResume=createUpdateResume(chrome);
const nativeUpdate=createNativeUpdateController(chrome,{activate:()=>scheduleInstalledUpdate(true),resume:updateResume});
const CLOUD_ALARM='orna-cloud-progress';
const SETTINGS_ALARM='orna-cloud-settings';
const records=createRecordStore(chrome.storage.local);
const cloudLibrary=createCloudLibrary(chrome.storage.local);
const pdfStorage=createPdfStorage(chrome,fetch,{onSettingsInvalidated:()=>scheduleSettingsRefresh(),onLocalEnabled:()=>scheduleLibrarySync().catch(()=>{})});
const pdfMetadata=createCloudPdfMetadata(chrome,fetch,{getScope:()=>pdfStorage.sessionScope(),onMissingCount:book=>scheduleCover(book,{force:true}).catch(()=>{})});
const cloudProgress=createCloudStatus(chrome,createCloudProgress(chrome,fetch,{library:cloudLibrary,pdfStorage,pdfMetadata,onSettingsInvalidated:()=>scheduleSettingsRefresh()}));
const cloudLifecycle=createCloudLifecycle(bookIds=>serialWrite(async signal=>{
  await ready;
  return cloudProgress.sync({bookIds,signal});
},{background:true}));
const visualProgress=getBrowserAdapter().visualProgress?.(chrome,{getScope:()=>pdfStorage.sessionScope(),onChanged:(before,next)=>cloudLifecycle.mark(changedOnlineIds(before,next))});
const confirmedProgress=getBrowserAdapter().confirmedProgress?.(chrome,{getScope:()=>pdfStorage.sessionScope(),onChanged:(before,next)=>cloudLifecycle.mark(changedOnlineIds(before,next))});
// Use the same serialized queue as imported/cloud progress and restore.
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  if(message?.namespace!=='orna-safari-progress'||!confirmedProgress)return false;
  serialWrite(async signal=>{await ready;signal?.throwIfAborted();return confirmedProgress.confirm(message,sender);})
    .then(result=>reply({ok:true,...result}),error=>reply({ok:false,error:error.message||String(error)}));
  return true;
});
async function syncCloudFallback(){
  await cloudLifecycle.flush();
  return serialWrite(async signal=>{await ready;return cloudProgress.sync({all:true,signal:AbortSignal.any([signal,AbortSignal.timeout(15000)])});},{background:true});
}
const coverJobs = new Map();
const documentCoverRenderer=getBrowserAdapter().coverRenderer?.();
let offscreenOpening = null;
let coverQueue = Promise.resolve();
const coverWatchdogs=new Map();
chrome.runtime.onMessage.addListener((message,sender)=>{
  if(message?.namespace==='orna-cover-progress'&&sender.id===chrome.runtime.id&&sender.url===chrome.runtime.getURL('src/offscreen.html')){
    coverWatchdogs.get(message.jobId)?.report(message);
  }
  return false;
});

// Only render covers for the user's explicitly saved records. The offscreen
// renderer runs independently of the extension popup's short lifetime.
async function mayReadCoverSource(url) {
  if (url.startsWith('file:')) return hasFileSchemeAccess(chrome);
  const parsed = new URL(url);
  return chrome.permissions.contains({ origins: [parsed.protocol + '//' + parsed.hostname + '/*'] });
}

async function openCoverRenderer() {
  if(documentCoverRenderer)return;
  if (!chrome.offscreen?.hasDocument || !chrome.offscreen?.createDocument) throw new Error('Cover rendering is not supported by this browser yet');
  if (await chrome.offscreen.hasDocument()) return;
  if (!offscreenOpening) {
    offscreenOpening = chrome.offscreen.createDocument({
      url: 'src/offscreen.html',
      reasons: ['BLOBS', 'WORKERS'],
      justification: 'Render locally cached covers for explicitly saved records'
    }).finally(() => { offscreenOpening = null; });
  }
  return offscreenOpening;
}

async function setCoverStatus(bookId, status, expectedUrl) {
  return serialWrite(async () => {
    const {coverStatuses={}}=await chrome.storage.local.get('coverStatuses');
    const current=await records.get(bookId);
    if(!current?.tracked||(expectedUrl!==undefined&&current.url!==expectedUrl))return false;
    const next = { ...status, rendererVersion: COVER_RENDERER_VERSION };
    const patch=JSON.stringify(coverStatuses[bookId])===JSON.stringify(next)?{}:{coverStatuses:{...coverStatuses,[bookId]:next}};
    const pageCount=next.pageCount;
    const book=Number.isSafeInteger(pageCount)&&pageCount>0&&next.url===current.url
      ? {...current,pdfMetadata:{url:current.url,pageCount}} : current;
    await records.update(book,current,patch);
    if(recordKind(book)==='pdf'&&(next.state==='ready'||Number.isSafeInteger(pageCount)&&pageCount>0))void pdfMetadata.sync().catch(()=>{});
    return true;
  },{background:true});
}

async function renderInOffscreen(book, jobId, needPageCount, sourceUrl) {
  // createDocument() may resolve just before the document's module registers
  // its message listener. Retry that startup race without retrying real PDF
  // parsing/permission errors.
  let lastError;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const response = await chrome.runtime.sendMessage({
        namespace: 'weblibrary-offscreen',
        type: 'render-cover',
        book, jobId, needPageCount, sourceUrl
      });
      if (!response) throw new Error('封面渲染进程尚未就绪');
      if (!response.ok) throw Object.assign(new Error(response.error || '第一页封面渲染失败'),{pageCount:response.pageCount});
      return response;
    } catch (error) {
      lastError = error;
      const message = error?.message || '';
      if (!/尚未就绪|Receiving end does not exist|Could not establish connection|message port closed/i.test(message)) {
        throw error;
      }
      await new Promise(resolve => setTimeout(resolve, (attempt + 1) * 120));
    }
  }
  throw lastError;
}

function scheduleCover(book, { force = false } = {}) {
  if (!book?.tracked||(!book.url&&!cloudLocalPdf(book))) return Promise.resolve();
  const web = recordKind(book) === 'web';
  if (coverJobs.has(book.id)) return coverJobs.get(book.id);
  const job = coverQueue.catch(() => {}).then(async () => {
    // Removed records must not be downloaded or rendered.
    const {coverStatuses={}}=await chrome.storage.local.get('coverStatuses');
    const current=await records.get(book.id);
    if(!current?.tracked||current.url!==book.url)return;
    if (!force && ['ready', ...(web ? ['web-fallback'] : [])].includes(coverStatuses[book.id]?.state)) return;
    const previous=coverStatuses[book.id];
    let pageCount=current.pdfMetadata?.url===book.url?current.pdfMetadata.pageCount:previous?.url===book.url?previous.pageCount:undefined;
    const metadata=()=>!web&&Number.isSafeInteger(pageCount)&&pageCount>0?{pageCount,url:book.url}:{};
    try {
      if(!web&&current.cloudPdfMetadata?.coverId&&!(force&&previous?.state==='ready'&&!pageCount)&&await pdfMetadata.restoreCover(current)){
        await setCoverStatus(book.id,{state:'ready',...metadata()},book.url);
        return;
      }
      const cloud=web?null:await pdfStorage.open(book,{forCover:true,signal:AbortSignal.timeout(5000)});
      if (!cloud&&(!book.url||!await mayReadCoverSource(book.url))) {
        await setCoverStatus(book.id, { state: 'permission-required',...metadata() },book.url);
        return;
      }
      if (!await setCoverStatus(book.id, { state: 'rendering',...metadata() },book.url)) return;
      await openCoverRenderer();
      let watchdog, result;
      const jobId=crypto.randomUUID();
      try {
        const timeout=new Promise((_,reject)=>{
          watchdog=createCoverWatchdog(()=>reject(new Error('封面生成超时')));
          coverWatchdogs.set(jobId,watchdog);
        });
        const render=documentCoverRenderer
          ?documentCoverRenderer.render({book,jobId,needPageCount:!web&&!pageCount,sourceUrl:cloud?.url},progress=>watchdog.report(progress))
          :renderInOffscreen(book,jobId,!web&&!pageCount,cloud?.url);
        result=await Promise.race([render,timeout]);
        if(!result?.ok)throw Object.assign(new Error(result?.error||'第一页封面渲染失败'),{pageCount:result?.pageCount});
        pageCount=result.pageCount??watchdog.pageCount??pageCount;
      } catch (error) {
        pageCount=error.pageCount??watchdog?.pageCount??pageCount;
        if (error.message === '封面生成超时') {
          if(documentCoverRenderer)documentCoverRenderer.cancel(jobId);
          else await chrome.offscreen.closeDocument().catch(() => {});
        }
        throw error;
      } finally { watchdog?.stop();coverWatchdogs.delete(jobId); }
      const retained = await setCoverStatus(book.id, { state: web && !result.rich ? 'web-fallback' : 'ready',...metadata() },book.url);
      // A removal during rendering must not resurrect a cached webpage cover.
      if(!retained&&documentCoverRenderer){
        await documentCoverRenderer.remove(book.id).catch(()=>{});
      }else if (!retained && web && result.rich) {
        await chrome.runtime.sendMessage({namespace:'weblibrary-offscreen', type:'remove-cover', bookId:book.id});
      }
    } catch (error) {
      await setCoverStatus(book.id, {
        state: web ? 'web-fallback' : 'error',
        error: error?.message || '封面生成失败',
        at: Date.now(),...metadata()
      },book.url);
    }
  }).finally(() => coverJobs.delete(book.id));
  coverJobs.set(book.id, job);
  coverQueue = job.catch(() => {});
  return job;
}

// Cloud-restored records need locally generated covers, just like enrollments.
chrome.storage.onChanged?.addListener((changes,area)=>{
  if(area!=='local')return;
  if(changes[PDF_STORAGE_KEY]){
    const {oldValue,newValue}=changes[PDF_STORAGE_KEY];
    for(const [id,entry] of Object.entries(newValue?.records||{})){
      if(entry.status!=='stored'||oldValue?.records?.[id]?.status==='stored')continue;
      Promise.resolve(coverJobs.get(id)).catch(()=>{}).then(async()=>{
        const book=await records.get(id);
        const status=(await chrome.storage.local.get('coverStatuses')).coverStatuses?.[id];
        if(book?.tracked&&(!status||['error','permission-required'].includes(status.state)))return scheduleCover(book,{force:true});
      }).catch(()=>{});
    }
  }
  if(changes[ACCOUNT_KEY]){invalidateNativeCache();serialWrite(async()=>{
    const {books=[]}=await records.list();
    const scope=await pdfStorage.sessionScope();
    const next=books.map(b=>{if(!b.cloudReader||b.cloudReader.scope===scope)return b;const out={...b};delete out.cloudReader;delete out.nativeReaderKey;if(out.progress){out.nativeProgressRestore='pending';delete out.nativeProgressSample;}return out;});
    if(next.some((b,i)=>b!==books[i]))await records.replace(next,{},books);
  }).catch(()=>{});}
  for(const [key,{oldValue,newValue:book}] of Object.entries(changes)){
    if(key.startsWith(BOOK_PREFIX)&&book?.tracked){
      if(book.cloudPdfMetadata?.coverId&&oldValue?.cloudPdfMetadata?.coverId!==book.cloudPdfMetadata.coverId){
        Promise.resolve(coverJobs.get(book.id)).catch(()=>{}).then(async()=>{
          const status=(await chrome.storage.local.get('coverStatuses')).coverStatuses?.[book.id];
          if(status?.state!=='ready')await scheduleCover(book,{force:true});
        }).catch(()=>{});
      }else if(book.url&&oldValue?.url!==book.url)scheduleCover(book).catch(console.error);
    }
  }
});
chrome.permissions.onAdded.addListener(() => {
  // When the user explicitly enables optional website access, retry
  // previously enrolled records without depending on the popup remaining open.
  records.list().then(({ books = [] }) => {
    for (const book of books) {
      if (!book.tracked) continue;
      // Permission can arrive while the original job is marking itself denied.
      const existing = coverJobs.get(book.id);
      Promise.resolve(existing).catch(() => {}).then(() => scheduleCover(book)).catch(console.error);
    }
  }).catch(console.error);
});

const queue=createPriorityQueue();
function serialWrite(fn,options){return queue.run(fn,options);}
let settingsRefresh=null;
function scheduleSettingsRefresh({onlyMissing=false}={}){
  if(!settingsRefresh)settingsRefresh=serialWrite(async signal=>{
    await ready;
    const scope=await pdfStorage.sessionScope();
    if(!scope)return;
    if(onlyMissing){const {[CLOUD_KEY]:cfg}=await chrome.storage.local.get(CLOUD_KEY);if(cfg?.settingsScope===scope&&typeof cfg.mode==='string')return;}
    return cloudProgress.refreshSettings(AbortSignal.any([signal,AbortSignal.timeout(10000)]));
  },{background:true}).catch(()=>{}).finally(()=>{settingsRefresh=null;});
  return settingsRefresh;
}
let nativeCache=null,nativeEpoch=0;
function invalidateNativeCache(){nativeCache=null;nativeEpoch++;}
async function readingFreshness(book,scope){
  const {[CLOUD_KEY]:cfg}=await chrome.storage.local.get(CLOUD_KEY);
  const settings=Boolean(scope&&cfg?.settingsScope===scope&&typeof cfg.mode==='string');
  if(!settings)return {settings:false};
  if(cfg.mode!=='orna_cloud'||cloudLocalPdf(book)&&!cfg.localEnabled)return {settings:true,disabled:true};
  const key=await recordKey(cfg.userId,book),known=cfg.known?.[key];
  return {settings:true,dirty:known?.page!==book.progress?.page};
}

async function init() {
  const existing = await chrome.storage.local.get('shelves');
  const updates = {};
  if (!Array.isArray(existing.shelves) || !existing.shelves.length) {
    updates.shelves = [{ id: DEFAULT_SHELF, name: '未分类' }];
  } else if (!existing.shelves.some(s => s.id === DEFAULT_SHELF)) {
    updates.shelves = [{ id: DEFAULT_SHELF, name: '未分类' }, ...existing.shelves];
  } else if (existing.shelves.some(s => s.id === DEFAULT_SHELF && s.name === 'Reading')) {
    updates.shelves = existing.shelves.map(s => s.id === DEFAULT_SHELF && s.name === 'Reading' ? { ...s, name: '未分类' } : s);
  }
  if (Object.keys(updates).length) await chrome.storage.local.set(updates);
  await chrome.alarms.create(ALARM_NAME, { periodInMinutes: 0.5 });
  if(chrome.runtime.getManifest?.().key&&!await chrome.alarms.get?.(UPDATE_ALARM))await chrome.alarms.create(UPDATE_ALARM,{periodInMinutes:0.5});
  if(chrome.runtime.getManifest?.().key&&chrome.runtime.getManifest?.().permissions?.includes('nativeMessaging')&&(await chrome.runtime.getPlatformInfo()).os==='mac'&&!await chrome.alarms.get?.(REMOTE_UPDATE_ALARM))await chrome.alarms.create(REMOTE_UPDATE_ALARM,{periodInMinutes:30});
  if(!await chrome.alarms.get?.(CLOUD_ALARM))await chrome.alarms.create(CLOUD_ALARM, { periodInMinutes: 2 });
  if((await chrome.alarms.get?.(SETTINGS_ALARM))?.periodInMinutes!==0.5)await chrome.alarms.create(SETTINGS_ALARM,{periodInMinutes:0.5});
}
const ready = init().catch(error => {
  console.error('Orna initialization failed:', error);
  throw error;
});

// Reconcile old renderer failures and jobs interrupted by an extension reload.
ready.then(async () => {
  const { books = [], coverStatuses = {} } = await records.list(['coverStatuses']);
  for (const book of books) {
    const status=coverStatuses[book.id];
    const safariRetry=Boolean(documentCoverRenderer&&needsSafariCoverRetry(status));
    const recover=recordKind(book)==='web'?!['ready','web-fallback'].includes(status?.state):shouldRecoverCover(status);
    if (book.tracked && (recover||safariRetry)) {
      scheduleCover(book,{force:safariRetry}).catch(console.error);
    }
  }
}).catch(console.error);
function scheduleInstalledUpdate(force=false){
  if(!chrome.runtime.getManifest?.().key||(!force&&nativeUpdate.isInstalling()))return;
  serialWrite(async signal=>{await ready;await checkInstalledUpdate(signal);},{background:true}).catch(console.error);
}
ready.then(()=>scheduleInstalledUpdate()).catch(console.error);
function scheduleRemoteUpdate(){
  // Host maintenance must not block version checks or update notices.
  nativeUpdate.check().catch(()=>{});
  nativeUpdate.maintainHost().catch(()=>{});
}
ready.then(scheduleRemoteUpdate).catch(()=>{});
ready.then(()=>updateResume.restore()).catch(()=>{});
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  if(message?.namespace!=='orna-native-update')return false;
  if(sender.id!==chrome.runtime.id||![chrome.runtime.getURL('src/popup.html'),chrome.runtime.getURL('src/library.html')].some(url=>sender.url===url||sender.url?.startsWith(url+'#')))return false;
  if(message.type==='completion'){
    updateResume.claim(sender).then(version=>reply({ok:true,version}),()=>reply({ok:false}));
    return true;
  }
  const action=({status:()=>nativeUpdate.check(),check:()=>nativeUpdate.check(true),install:()=>nativeUpdate.install(message.version,sender),dismiss:()=>nativeUpdate.dismiss(message.version)})[message.type];
  if(!Object.hasOwn({status:1,check:1,install:1,dismiss:1},message.type))return false;
  action().then(state=>reply({ok:true,state}),async()=>reply({ok:false,state:await nativeUpdate.status()}));
  return true;
});

async function updateKnownTab(tab) {
  const url = tab?.url || tab?.pendingUrl;
  if (!describeRecordUrl(url)&&!cloudReaderPath(url)) return;
  await serialWrite(async () => {
    await ready;
    const { books = [] } = await records.list();
    const next = touchTrackedBook(books, url, Date.now());
    if (next !== books) await records.replace(next,{},books);
  });
}

// All capture and restore writes share the existing serialized queue.
// Profile discovery is automatic and local; failure never changes a page.
async function refreshNativeProgress(includeSamples=false,signal) {
  const epoch=nativeEpoch,native=getBrowserAdapter().nativeProgress;
  if(!native)return {sampled:false,updated:0};
  const {books=[],nativeProgressDb:previousDb}=await records.list(['nativeProgressDb']);
  const scope=books.some(b=>b.cloudReader)?await pdfStorage.sessionScope():null;
  let activeBooks=books.map(b=>{
    if(!b.cloudReader||scope&&b.cloudReader.scope===scope)return b;
    const out={...b};delete out.cloudReader;delete out.nativeReaderKey;if(out.progress){out.nativeProgressRestore='pending';delete out.nativeProgressSample;}return out;
  });
  if(activeBooks.every((b,i)=>b===books[i]))activeBooks=books;
  const keys=native.keys(activeBooks);
  if(!keys.size)return {sampled:false,updated:0};
  let db;
  try{
    signal?.throwIfAborted();
    db=await native.discover(books,{signal});
    if(!db){if(epoch===nativeEpoch)nativeCache=null;return {sampled:false,updated:0};}
    const samples=await native.read(db,keys,undefined,signal);
    signal?.throwIfAborted();
    const baseline=db!==previousDb?activeBooks.map(book=>{
      if(book.nativeProgressRestore!=='armed')return book;
      const next={...book};delete next.nativeProgressSample;return next;
    }):activeBooks;
    const next=native.apply(baseline,samples,undefined,keys);
    if(next!==books){
      await records.replace(next,{},books);
      cloudLifecycle.mark(changedOnlineIds(books,next));
    }
    if(epoch===nativeEpoch)nativeCache={sampled:true,samples,sampledKeys:keys,scope};
    return {sampled:true,updated:next.filter((b,i)=>b.progress!==books[i].progress).length,...(includeSamples?{samples,sampledKeys:keys}: {})};
  }catch(error){
    if(epoch===nativeEpoch)nativeCache=null;
    return {sampled:false,updated:0,...(db?{warning:error.message}: {})};
  }
}
function nativeKeyForCloudReader(url){
  const native=getBrowserAdapter().nativeProgress;
  return native?{nativeKey:native.recordKey(url)}:{};
}
async function handleAction(message,signal,receivedAt=performance.now()) {
  await ready;
  switch (message.type) {
    case 'chrome-visual-start': {
      if(!visualProgress)throw Error('当前浏览器不支持此采集方式。');
      const result=await visualProgress.start(message.tabId,message.url,signal);
      // The action popup can temporarily own focus. Retry after it closes;
      // the normal reading alarm remains the durable fallback.
      if(!result.recognized)setTimeout(()=>serialWrite(s=>visualProgress.sample(s),{background:true}).catch(()=>{}),1000);
      return result;
    }
    case 'resolve-pdf-reader': {
      const tab=await chrome.tabs.get(message.tabId);
      if(!tab?.active||tab.url!==message.expectedUrl)return {reader:null};
      const scope=cloudReaderPath(tab.url)?await pdfStorage.sessionScope():null;
      const candidate=matchTrackedPdfTab(await records.identities(),tab,scope);
      const book=candidate&&await records.get(candidate.id);
      const latest=await chrome.tabs.get(tab.id);
      if(latest.url!==tab.url||!latest.active||scope&&await pdfStorage.sessionScope()!==scope)return {reader:null};
      return {reader:matchTrackedPdfTab(book?[book]:[],latest,scope)?{bookId:book.id,scope}:null};
    }
    case 'chrome-visual-stop': {
      return visualProgress?.stop(message.tabId)||{enabled:false};
    }
    case 'refresh-native-progress': {
      const native=await refreshNativeProgress(false,signal);
      // Listing records must reconcile remote pages even if the local Edge
      // database is inaccessible or none of the PDF tabs are open.
      try{signal?.throwIfAborted();const deadline=AbortSignal.timeout(15000);const result=await cloudProgress.sync({all:true,signal:signal?AbortSignal.any([signal,deadline]):deadline});if(result.state==='disabled')return refreshNativeProgress(false,signal);}
      catch{/* Local records remain usable offline; the cloud monitor reports failure. */}
      return native;
    }
    case 'open-record': {
      const timings={queueMs:Math.round(performance.now()-receivedAt)};
      const finish=()=>{timings.totalMs=Math.round(performance.now()-receivedAt);console.debug('[Orna] Continue reading',timings);return {opened:true,timings};};
      const existing=await records.get(message.bookId);
      if(!existing?.tracked)throw Error('记录不存在。');
      if(!existing.url&&!cloudLocalPdf(existing))throw Error('本地 PDF 源路径不可用。');
      const online=Boolean(cloudPdfUrl(existing)||cloudLocalPdf(existing));
      const loginScope=online||existing.cloudReader||nativeCache?.scope?await pdfStorage.sessionScope():null;
      const useCloud=online&&Boolean(loginScope);
      const scopedExisting=existing.cloudReader&&existing.cloudReader.scope!==loginScope?{...existing,cloudReader:undefined}:existing;
      if(await focusOpenRecord(scopedExisting)){timings.reusedTab=true;return finish();}
      const native=getBrowserAdapter().nativeProgress;
      let refreshed={sampled:false};
      let start=performance.now();
      if(recordKind(existing)==='pdf'&&native&&(existing.url||existing.cloudReader?.nativeKey)){
        const keys=native.keys([existing]);
        const scope=nativeCache?.scope||existing.cloudReader?loginScope:null;
        // A completed capture is invalidated by lifecycle events, not time.
        // With no proof of a completed capture (including worker restart),
        // or a missing page, retain the bounded native recovery path.
        if(existing.progress&&nativeCache&&nativeCache.scope===scope&&[...keys].every(k=>nativeCache.sampledKeys.has(k))){
          refreshed=nativeCache;timings.nativeCache=true;
        }else{
          refreshed=await refreshNativeProgress(true,AbortSignal.timeout(250));
        }
      }
      timings.nativeMs=Math.round(performance.now()-start);
      start=performance.now();
      let freshness={settings:false},needsSync=false,cloud=null;
      if(useCloud){
        const currentBook=await records.get(existing.id)||existing;
        freshness=await readingFreshness(currentBook,loginScope);
        timings.settingsCache=freshness.settings;
        // A newly enrolled/restored record may have neither a local page nor
        // settings yet. Give this one cold start a bounded chance to restore
        // the remote page; a known local page never waits for settings.
        if(!freshness.settings&&(!currentBook.url||!Number.isSafeInteger(currentBook.progress?.page))){
          await cloudProgress.status(AbortSignal.timeout(650));
          freshness=await readingFreshness(currentBook,loginScope);
        }
        if(!freshness.settings)scheduleSettingsRefresh({onlyMissing:true});
        else if(!freshness.disabled&&await pdfStorage.sessionScope()===loginScope){
          // Both read endpoints enforce their own server-side authorization.
          // Signing has no progress dependency; start both using the same
          // account snapshot. Only the progress path mutates record state.
          const progressStart=performance.now(),signingStart=performance.now();
          const progress=cloudProgress.sync({bookIds:[existing.id],pullOnly:true,signal:AbortSignal.timeout(Number.isSafeInteger(currentBook.progress?.page)?650:1500)})
            .finally(()=>{timings.progressMs=Math.round(performance.now()-progressStart);});
          const signing=pdfStorage.open(currentBook,{signal:AbortSignal.timeout(3000)})
            .finally(()=>{timings.signingMs=Math.round(performance.now()-signingStart);});
          const [pulled,signed]=await Promise.allSettled([progress,signing]);
          const state=pulled.status==='fulfilled'?pulled.value.state:null;
          needsSync=state!=='enabled'&&state!=='disabled';
          freshness=await readingFreshness(await records.get(existing.id)||existing,loginScope);
          // Never use a signed URL if progress rejected the account/mode,
          // or if the account/cache changed while the requests were in flight.
          if(signed.status==='fulfilled'&&freshness.settings&&!freshness.disabled&&
             !['mode-changed','account-changed','signed-out','disabled','unsupported'].includes(state)&&
             await pdfStorage.sessionScope()===loginScope)cloud=signed.value;
        }
        if(freshness.dirty||needsSync)cloudLifecycle.mark([existing.id]);
      }
      timings.progressMs??=0;
      timings.signingMs??=0;
      const book=await records.get(message.bookId);
      if(!book?.tracked)throw Error('记录不存在。');
      // Native progress collection may take time; check again before create.
      const scopedBook=book.cloudReader&&book.cloudReader.scope!==await pdfStorage.sessionScope()?{...book,cloudReader:undefined}:book;
      if(await focusOpenRecord(scopedBook)){timings.reusedTab=true;return finish();}
      if(cloud&&await pdfStorage.sessionScope()!==loginScope)cloud=null;
      if(!cloud&&!book.url)throw Error('本地源路径和云端 PDF 均不可用。');
      const target=cloud?{...book,url:cloud.url}:book;
      const alias=cloud?{path:cloudReaderPath(cloud.url),...nativeKeyForCloudReader(cloud.url),scope:cloud.scope}:null;
      // Reuse a pre-open native snapshot for the restore baseline instead
      // of re-reading SQLite after a remote page changed.
      const baselined=native&&refreshed.sampled&&book.nativeProgressRestore==='pending'&&book.nativeProgressSample===undefined
        ?native.apply((await records.identities()).map(b=>b.id===book.id?book:b),refreshed.samples,undefined,refreshed.sampledKeys).find(b=>b.id===book.id)||book:book;
      let safeBook=baselined;
      if(!alias&&baselined.cloudReader&&baselined.cloudReader.scope!==loginScope){
        safeBook={...baselined};
        delete safeBook.cloudReader;delete safeBook.nativeReaderKey;delete safeBook.nativeProgressSample;
        if(safeBook.progress)safeBook.nativeProgressRestore='pending';
      }
      const aliased=alias?{...safeBook,cloudReader:alias}:safeBook;
      if(native&&alias&&safeBook.progress){
        const baselineStart=performance.now();
        refreshed=await sampleReaderDestination(native,safeBook,target.url,refreshed,{signal});
        timings.handoffBaselineMs=Math.round(performance.now()-baselineStart);
        signal?.throwIfAborted();
        if(await pdfStorage.sessionScope()!==loginScope)throw Error('云端账号已切换，请重新打开。');
      }
      const armed=native?native.prepareHandoff(safeBook,target.url,alias,refreshed.samples,refreshed.sampled,refreshed.sampledKeys):armRestore(aliased,false);
      // Save the destination alias/guard before opening, so a fast native
      // viewer cannot publish an initialization row under the old identity.
      if(armed!==book)await records.update(armed,book);
      try{await chrome.tabs.create({url:readingUrl(target)});}
      catch(error){if(armed!==book)await records.update(book,armed);throw error;}
      return finish();
    }
    case 'export-backup': {
      const progress=await refreshNativeProgress();
      const existing = await records.list(['shelves']);
      return { backup: createBackup(existing), ...(progress.warning?{warning:progress.warning}:{}) };
    }
    case 'import-backup': {
      // Validate entire file and build a merge before touching persistent data.
      const existing = await records.list(['shelves']);
      const merged = mergeBackup(existing, message.backup);
      await records.replace(markImportedProgress(existing.books||[],merged.books),{shelves:merged.shelves},existing.books);
      return {
        addedRecords: merged.addedRecords,
        existingRecords: merged.existingRecords,
        addedCategories: merged.addedCategories
      };
    }
    case 'enroll-current': {
      const tab = await chrome.tabs.get(message.tabId);
      const input = describeRecordUrl(tab?.url || tab?.pendingUrl);
      if (!input) throw new Error('当前标签页不支持收藏，请打开网页或 PDF。');
      if (message.expectedUrl !== undefined && input.url !== message.expectedUrl) throw new Error('页面已变化，请刷新后重试。');
      return addBook({ ...input, title: deriveRecordTitle(tab, input) }, message.shelfId);
    }
    case 'enroll-link': {
      const input = describeRecordUrl(message.url);
      if (!input) throw new Error('请输入有效的网页或 PDF 链接。');
      if (input.url.startsWith('file:') && !await hasFileSchemeAccess(chrome)) throw new Error('请在浏览器扩展详情中开启「允许访问文件网址」。');
      return addBook({ ...input, title: message.title }, message.shelfId);
    }
    case 'enroll-online': {
      const url = normalizePdfUrl(message.url);
      if (!url || !/^https?:\/\//i.test(url)) throw new Error('请输入有效的 http(s) PDF 链接。');
      return addBook({ url, title: message.title }, message.shelfId);
    }
    case 'remove-book': {
      const { books = [], coverStatuses = {} } = await records.list(['coverStatuses']);
      const deletion=await cloudLibrary.deletionPatch({books:books.filter(b=>b.id===message.bookId)});
      const nextStatuses = { ...coverStatuses };
      delete nextStatuses[message.bookId];
      await records.replace(books.filter(b=>b.id!==message.bookId),{coverStatuses:nextStatuses,...deletion},books);
      return { removed: true };
    }
    case 'generate-cover':
    case 'recover-cover': {
      const book=await records.get(message.bookId);
      if (!book?.tracked) throw new Error('记录不存在。');
      const {coverStatuses={}}=await chrome.storage.local.get('coverStatuses');
      const status=coverStatuses[book.id],missing=message.missing!==false;
      const recover=recordKind(book)==='web'?missing&&status?.state==='ready':
        shouldRecoverCover(status,{missing,missingPageCount:missingCoverPageCount(book,status)});
      if (message.type === 'recover-cover' && !recover) {
        return { queued: false };
      }
      scheduleCover(book, { force: true }).catch(console.error);
      return { queued: true };
    }
    case 'rename-record': {
      const book=await records.get(message.bookId);
      const books=book?[book]:[];
      const next=renameRecord(books,message.bookId,message.title);
      if(next!==books&&next[0])await records.update(next[0],book);
      return {updated:true};
    }
    case 'set-reading-status': {
      const book=await records.get(message.bookId);
      const books=book?[book]:[];
      const next=updateReadingStatus(books,message.bookId,message.status,Date.now());
      if(next!==books&&next[0])await records.update(next[0],book);
      return {updated:true};
    }
    case 'move-book': {
      const {shelves=[]}=await chrome.storage.local.get('shelves');
      if(!shelves.some(s=>s.id===message.shelfId))throw Error('类别不存在。');
      const book=await records.get(message.bookId);
      if(!book)throw Error('书籍不存在。');
      await records.update({...book,shelfId:message.shelfId},book);
      return { moved: true };
    }
    case 'rename-category': {
      const { shelves = [] } = await chrome.storage.local.get('shelves');
      const next = renameCategory(shelves, message.shelfId, message.name);
      if (next !== shelves) await chrome.storage.local.set({ shelves: next });
      return { renamed: true };
    }
    case 'delete-category': {
      const { shelves = [], books = [] } = await records.list(['shelves']);
      const next = deleteCategory(shelves, books, message.shelfId);
      const deletion=await cloudLibrary.deletionPatch({shelves:shelves.filter(s=>s.id===message.shelfId)});
      await records.replace(next.books,{shelves:next.shelves,...deletion},books);
      return { moved: next.moved };
    }
    case 'create-category': {
      const name = validateCategoryName(message.name);
      const { shelves = [] } = await chrome.storage.local.get('shelves');
      assertCategoryUnique(shelves, name);
      const category = { id: crypto.randomUUID(), name };
      await chrome.storage.local.set({ shelves: [...shelves, category] });
      return { category };
    }
    case 'create-category-and-enroll': {
      // Resolve and validate the URL BEFORE writing either category or record.
      // These two changes share a single storage.local.set commit.
      const name = validateCategoryName(message.name);
      let input;
      if (message.url !== undefined) {
        const descriptor = describeRecordUrl(message.url);
        if (!descriptor) throw new Error('链接无效，类别和记录均未创建。');
        if (descriptor.url.startsWith('file:') && !await hasFileSchemeAccess(chrome)) throw new Error('请在浏览器扩展详情中开启「允许访问文件网址」。');
        input = { ...descriptor, title: message.title };
      } else {
        const tab = await chrome.tabs.get(message.tabId);
        const descriptor = describeRecordUrl(tab?.url || tab?.pendingUrl);
        if (!descriptor) throw new Error('当前标签页不支持收藏，类别和记录均未创建。');
        if (message.expectedUrl !== undefined && descriptor.url !== message.expectedUrl) throw new Error('页面已变化，请刷新后重试。');
        input = { ...descriptor, title: deriveRecordTitle(tab, descriptor) };
      }
      const { shelves = [], books = [] } = await records.list(['shelves']);
      assertCategoryUnique(shelves, name);
      const category = { id: crypto.randomUUID(), name };
      const result = enrollBook(books, input, Date.now(), category.id);
      // Reorganizing a previously enrolled PDF must still put it into
      // the new category without inserting a duplicate record.
      const nextBooks = result.added ? result.books
        : result.books.map(book => book.id === result.book.id
          ? { ...book, shelfId: category.id }
          : book);
      await records.replace(nextBooks,{shelves:[...shelves,category]},books);
      return {
        category,
        book: nextBooks.find(book => book.id === result.book.id),
        added: result.added
      };
    }
    default:
      throw new Error('未知操作。');
  }
}

async function addBook(input, shelfId) {
  const { books = [], shelves = [] } = await records.list(['shelves']);
  const targetShelf = shelves.some(s => s.id === shelfId) ? shelfId : DEFAULT_SHELF;
  const result = enrollBook(books, input, Date.now(), targetShelf);
  if (result.added || result.books.length !== books.length) {
    await records.replace(result.books,{},books);
  }
  return { added: result.added, book: result.book };
}

chrome.runtime.onInstalled.addListener(details => {
  serialWrite(async () => { await ready; await openWelcomeOnInstall(details); }).catch(console.error);
  if(details.reason==='install'||details.reason==='update'){scheduleSettingsRefresh({onlyMissing:true});syncCloudFallback().catch(()=>{});}
});

const libraryMutations=new Set(['enroll-current','enroll-link','enroll-online','create-category-and-enroll','create-category','rename-category','delete-category','rename-record','set-reading-status','move-book','remove-book','import-backup']);
let libraryTimer=null;
async function scheduleLibrarySync(){
  if(!(await chrome.storage.local.get(ACCOUNT_KEY))[ACCOUNT_KEY])return;
  if(libraryTimer!==null)clearTimeout(libraryTimer);
  libraryTimer=setTimeout(()=>{libraryTimer=null;syncCloudFallback().catch(()=>{});},500);
}
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.namespace !== 'weblibrary') return false;
  if(['chrome-visual-start','chrome-visual-stop','resolve-pdf-reader'].includes(message.type)&&(_sender.id!==chrome.runtime.id||_sender.url!==chrome.runtime.getURL('src/popup.html')))return false;
  const receivedAt=performance.now();
  serialWrite(signal=>handleAction(message,signal,receivedAt),{foreground:message.type==='open-record',background:message.type==='refresh-native-progress'})
    .then(result => {
      sendResponse({ ok: true, ...result });
      if(libraryMutations.has(message.type))scheduleLibrarySync().catch(()=>{});
      if (result.book) {
        scheduleCover(result.book).catch(console.error);
        if(recordKind(result.book)==='pdf')serialWrite(async signal=>{
          await refreshNativeProgress(false,signal);
          signal.throwIfAborted();
          if(cloudPdfUrl(result.book)||cloudLocalPdf(result.book))await cloudProgress.sync({bookIds:[result.book.id],signal});
        },{background:true}).catch(()=>{});
      }
      if (message.type === 'import-backup') {
        records.list().then(({books = []}) => {
          for (const book of books) if (recordKind(book) === 'web') scheduleCover(book).catch(console.error);
        }).catch(console.error);
      }
    })
    .catch(error => sendResponse({ ok: false, error: error.message || String(error) }));
  return true;
});

chrome.tabs.onUpdated.addListener((_tabId, changes, tab) => {
  if(confirmedProgress&&(changes.url||changes.status==='loading'))serialWrite(()=>confirmedProgress.revoke(_tabId),{background:true}).catch(()=>{});
  if(changes.url){
    invalidateNativeCache();visualProgress?.invalidate();
    if(visualProgress)serialWrite(()=>visualProgress.stop(_tabId),{background:true}).catch(()=>{});
  }
  if (changes.url || changes.status === 'complete') updateKnownTab(tab).catch(console.error);
});
chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  visualProgress?.invalidate();
  try { await updateKnownTab(await chrome.tabs.get(tabId)); } catch { /* tab closed */ }
});
// Chromium exposes no native PDF page-change event. Sample after tab close
// and on the existing reading alarm; only changed online pages are queued.
chrome.windows?.onFocusChanged?.addListener(()=>visualProgress?.invalidate());
chrome.tabs.onRemoved?.addListener(tabId=>{
  if(confirmedProgress)serialWrite(()=>confirmedProgress.revoke(tabId),{background:true}).catch(()=>{});
  visualProgress?.invalidate();
  if(visualProgress)serialWrite(()=>visualProgress.stop(tabId),{background:true}).catch(()=>{});
  invalidateNativeCache();
  serialWrite(async signal=>{await ready;await refreshNativeProgress(false,signal);},{background:true})
    .then(()=>cloudLifecycle.flush()).catch(()=>{});
});
chrome.runtime.onStartup?.addListener(()=>{scheduleSettingsRefresh({onlyMissing:true});syncCloudFallback().catch(()=>{});});
// Best effort when the worker is alive; the alarm retries if it was suspended.
globalThis.addEventListener?.('online',()=>{scheduleSettingsRefresh();syncCloudFallback().catch(()=>{});});

async function readingTick() {
  // Do not invent foreground reading time when the browser lacks idle detection.
  if (!chrome.idle?.queryState || !chrome.storage.session) return;
  await ready;
  const now = Date.now();
  const focusedWindow = await chrome.windows.getLastFocused();
  let url = null;
  if (focusedWindow?.focused && await chrome.idle.queryState(60) === 'active') {
    const [tab] = await chrome.tabs.query({ active: true, windowId: focusedWindow.id });
    url = tab?.url;
  }
  const { books = [] } = await records.list();
  url = findTrackedRecord(books, url)?.url ?? null;

  const { readingSample } = await chrome.storage.session.get('readingSample');
  await chrome.storage.session.set({ readingSample: { url, time: now } });
  if (!url || !readingSample || readingSample.url !== url) return;
  const elapsed = Math.min(35, Math.max(0, (now - readingSample.time) / 1000));
  if (elapsed < 2) return;
  await serialWrite(async () => {
    const { books: latest = [] } = await records.list();
    const next = addReadingSeconds(latest, url, elapsed);
    if (next !== latest) await records.replace(next,{},latest);
  });
}

chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  if(message?.namespace!=='orna-pdf-storage'||!['snapshot','retry'].includes(message.type)||sender.id!==chrome.runtime.id||!sender.url?.startsWith(chrome.runtime.getURL('src/')))return false;
  if(message.type==='retry')pdfStorage.retry(message.bookId).then(result=>reply({ok:true,...result}),()=>reply({ok:false}));
  else pdfStorage.snapshot().then(({records})=>reply({ok:true,records}),()=>reply({ok:false}));
  return true;
});
let manualCloudSync=null;
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  if(message?.namespace!=='orna-cloud'||sender.id!==chrome.runtime.id||!sender.url?.startsWith(chrome.runtime.getURL('src/')))return false;
  if(!['status','snapshot','attach','sync','consent'].includes(message.type))return false;
  let result;
  if(message.type==='snapshot'||(message.type==='status'&&cloudProgress.isSyncing())){
    result=cloudProgress.snapshot();
  }else if(message.type==='consent'){
    result=serialWrite(async()=>{await ready;try{return await cloudProgress.sync({all:true,consent:true,signal:AbortSignal.timeout(15000)});}catch{return cloudProgress.snapshot();}});
  }else if(message.type==='sync'){
    // Coalesce clicks across popup/library and do not queue a duplicate
    // behind an active automatic batch. The monitor publishes its outcome.
    if(!manualCloudSync){
      if(cloudProgress.isSyncing())result=cloudProgress.snapshot();
      else manualCloudSync=serialWrite(async signal=>{
        await ready;
        try{return await cloudProgress.sync({all:true,refreshSettings:true,signal:AbortSignal.any([signal,AbortSignal.timeout(15000)])});}
        catch{return cloudProgress.snapshot();}
      },{background:true}).finally(()=>{manualCloudSync=null;});
    }
    result=result||manualCloudSync;
  }else{
    result=serialWrite(async signal=>{await ready;return cloudProgress[message.type](signal);},{background:message.type==='status'});
  }
  result.then(value=>reply({ok:true,...value}),()=>reply({ok:false}));
  return true;
});
chrome.alarms.onAlarm.addListener(alarm => {
  if(alarm.name===CLOUD_ALARM)syncCloudFallback().catch(()=>{});
  if(alarm.name===SETTINGS_ALARM)scheduleSettingsRefresh();

  if(alarm.name===UPDATE_ALARM)scheduleInstalledUpdate();
  if(alarm.name===REMOTE_UPDATE_ALARM)scheduleRemoteUpdate();
  if (alarm.name === ALARM_NAME) {
    readingTick().catch(console.error).then(()=>serialWrite(async signal=>{await ready;await refreshNativeProgress(false,signal);await visualProgress?.sample(signal);},{background:true})).catch(console.error);
  }
});

installAccountBackground(chrome,()=>{scheduleSettingsRefresh();syncCloudFallback().catch(()=>{});});
