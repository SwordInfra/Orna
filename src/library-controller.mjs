import {createPdfAnnotations} from './pdf-annotations.mjs';
import {annotationChannel} from './reader/annotation-bridge.mjs';
import {scopedReaderAllowed} from './reader/runtime.mjs';
import {cloudReaderUrl,cloudReaderKey,isMimeSender,mimeRecordUrl,createCloudReaderHandoffs} from './reader/route.mjs';
import {describeCurrentTab,bindEnrolledPdf} from './reader/mime.mjs';
import {prepareReadingTick} from './cloud-reading-activity.mjs';
import {readerForegroundPeriod} from './reader/activity.mjs';
import {readingSampleInterval} from './reading-activity.mjs';
import {clearPdfCache,prepareCachedPdf} from './reader/pdf-cache.mjs';
import {createCacheTransfer} from './reader/cache-transfer.mjs';
import {readerProgress} from './reader/progress.mjs';
import {limitsExpanded} from './cloud-entitlements.mjs';
import {hasFileSchemeAccess} from './browser/identity.mjs';
import {PDF_STORAGE_KEY} from './cloud-pdf-storage.mjs';
import {cloudPdfUrl,cloudLocalPdf,CLOUD_KEY,recordKey} from './cloud-progress.mjs';
import {createCloudLifecycle} from './cloud-lifecycle.mjs';
import {ACCOUNT_KEY} from './account-client.mjs';
import {focusOpenRecord} from './open-record.mjs';
import {createPriorityQueue} from './priority-queue.mjs';
import { openWelcomeOnInstall } from './welcome.mjs';
import { validateCategoryName, assertCategoryUnique, renameCategory, deleteCategory } from './category-management.mjs';
import { updateReadingStatus, promoteReadingStatus, READING_THRESHOLD_SECONDS } from './reading-status.mjs';
import {stampRecordFields,stampRecordChanges,stampCategoryName} from './cloud-library.mjs';
import {
  normalizePdfUrl, describeRecordUrl, deriveRecordTitle, recordKind, createEnrolledBook, renameRecord
} from './core.mjs';
import { COVER_RENDERER_VERSION, shouldRecoverCover, missingCoverPageCount, cloudCoverPresentation } from './cover-state.mjs';
import {createCoverWatchdog} from './cover-transfer.mjs';

import {BOOK_PREFIX,bookKey} from './record-store.mjs';
import {createAccountLibraryServices} from './account-library-services.mjs';
import {libraryStorageKey} from './account-library-storage.mjs';
import {validateCoverJob} from './cover-job-access.mjs';

// One independent controller owns a library's queues,
// cover jobs, and cloud clients. A scoped controller cannot follow a login
// change into the next account; the router replaces it instead.
export function createLibraryController(services,{schemaReadyPromise=Promise.resolve(1),register}={}){
const chrome=services.browser;
const assertActive=services.assertActive;
const reportError=error=>{if(error?.name!=='AbortError'&&!services.signal.aborted)console.error(error);};
const removers=[];
const listen=register||((event,fn)=>{event?.addListener(fn);removers.push(()=>event?.removeListener?.(fn));});
const trustedScopedMessage=(message,sender)=>sender?.id===chrome.runtime.id&&sender.url?.startsWith(chrome.runtime.getURL('src/'))&&message.accessId===services.lease.accessId;

const DEFAULT_SHELF = 'reading';
const ALARM_NAME = 'reading-tick';
const CLOUD_ALARM='orna-cloud-progress';
const SETTINGS_ALARM='orna-cloud-settings';
const {records,cloudLibrary,pdfStorage,pdfMetadata,cloudProgress,cloudReadingActivity}=services;
const readerHandoffs=createCloudReaderHandoffs();
const {accessId:readerAccessId}=services.lease;
const cacheTransfer=createCacheTransfer({
  readerUrl:chrome.runtime.getURL('src/reader/reader.html'),signal:services.signal,
  async check(tabId,source){
    const [tab,scope,allowed]=await Promise.all([
      chrome.tabs.get(tabId),pdfStorage.sessionScope(),scopedReaderAllowed(chrome.storage.local)
    ]);
    await assertActive();
    return allowed&&scope===source.scope&&tabHasKey(tab,source.key);
  }
});
services.signal.addEventListener('abort',()=>void clearPdfCache(readerAccessId),{once:true});
const annotations=createPdfAnnotations({
  store:services.annotationStore,storage:services.storage,authorizedFetch:services.authorizedFetch,
  serialize:fn=>serialWrite(fn),onSettingsInvalidated:()=>scheduleSettingsRefresh(),
  notify(id,fingerprint,error){
    if(services.signal.aborted)return;
    const channel=new BroadcastChannel(annotationChannel(readerAccessId,id));
    channel.postMessage({fingerprint,error});
    channel.close();
  }
});
function flushAnnotations(){
  if(services.annotationStore&&services.lease.owner!=='guest')void annotations.flush().catch(reportError);
}
const cloudBook=key=>pdfStorage.readerBook(key,readerHandoffs.id(key));
function tabHasKey(tab,key){
  return cloudReaderKey(tab?.url)===key&&(!tab.pendingUrl||cloudReaderKey(tab.pendingUrl)===key);
}
const cloudLifecycle=createCloudLifecycle(bookIds=>serialWrite(async signal=>{
  await ready;
  return cloudProgress.sync({bookIds,signal});
},{background:true}));
let activitySync=null;
function scheduleActivitySync({force=false}={}){
  if(services.lease.owner==='guest')return Promise.resolve();
  if(!activitySync)activitySync=serialWrite(signal=>cloudReadingActivity.sync({force,signal:AbortSignal.any([signal,AbortSignal.timeout(15000)])}),{background:true})
    .catch(()=>{}).finally(()=>{activitySync=null;});
  return activitySync;
}
async function syncCloudFallback(){
  await ready;
  void scheduleActivitySync();
  await cloudLifecycle.flush();
  const result=await serialWrite(async signal=>{await ready;return cloudProgress.sync({all:true,signal:AbortSignal.any([signal,AbortSignal.timeout(15000)])});},{background:true});
  // A restored record can arrive before settings/identity are ready. Retry
  // failed thumbnail downloads after a successful catalog synchronization.
  if(result?.mode==='orna_cloud'){
    flushAnnotations();
    const {books=[],coverStatuses={}}=await records.list(['coverStatuses']);
    for(const book of books)if(book.cloudPdfMetadata?.coverId&&coverStatuses[book.id]?.state!=='ready')scheduleCover(book,{force:true}).catch(reportError);
  }
  return result;
}
const coverJobs = new Map();
let offscreenOpening = null;
let coverQueue = Promise.resolve();
const coverWatchdogs=new Map();
// Offscreen documents have runtime messaging but not storage.local. Resolve
// their cache lease here, and revalidate it before and after each cache op.
listen(chrome.runtime.onMessage,(message,sender,reply)=>{
  if(message?.namespace!=='orna-cover-access'||sender.id!==chrome.runtime.id||sender.url!==chrome.runtime.getURL('src/offscreen.html'))return false;
  ready.then(async()=>{
    await assertActive();
    return validateCoverJob(services.lease,records,message);
  }).then(reply,()=>reply({ok:false}));
  return true;
});
listen(chrome.runtime.onMessage,(message,sender)=>{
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

async function setCoverStatus(bookId, status, expectedUrl, expectedCoverId) {
  return serialWrite(async () => {
    const {coverStatuses={}}=await chrome.storage.local.get('coverStatuses');
    const current=await records.get(bookId);
    if(!current?.tracked||(expectedUrl!==undefined&&current.url!==expectedUrl)||(expectedCoverId&&current.cloudPdfMetadata?.coverId!==expectedCoverId))return false;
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
      await assertActive();
      const response = await chrome.runtime.sendMessage({
        namespace: 'weblibrary-offscreen',
        type: 'render-cover',
        book, jobId, needPageCount, sourceUrl,accessId:services.lease.accessId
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

// Cloud thumbnails are small independent downloads, never PDF render jobs.
async function restoreCloudCover(book) {
  const coverId=book.cloudPdfMetadata.coverId;
  const count=book.pdfMetadata?.url===book.url?book.pdfMetadata.pageCount:book.cloudPdfMetadata.pageCount;
  const metadata=Number.isSafeInteger(count)&&count>0?{pageCount:count,url:book.url}:{};
  const set=state=>setCoverStatus(book.id,{state,...metadata},book.url,coverId);
  const cached=await services.cache.getCoverBlob(book.id).catch(()=>null);
  if(cached?.size&&cached.type==='image/jpeg'){
    await set('ready');return;
  }
  if(!await set('downloading'))return;
  const restored=await pdfMetadata.restoreCover(book).catch(()=>false);
  await set(restored?'ready':'download-error');
}

function scheduleCover(book, { force = false } = {}) {
  if (!book?.tracked||(!book.url&&!cloudLocalPdf(book)&&!book.cloudPdfMetadata?.coverId)) return Promise.resolve();
  if (coverJobs.has(book.id)) return coverJobs.get(book.id);
  const job = (async()=>{
    await ready;
    const current=await records.get(book.id);
    if(!current?.tracked||current.url!==book.url)return;
    const web=recordKind(current)==='web';
    const cloudAvailable=async current=>current.cloudPdfMetadata?.coverId&&cloudCoverPresentation(current,null,(await chrome.storage.local.get(CLOUD_KEY))[CLOUD_KEY]?.mode);
    if(await cloudAvailable(current))return restoreCloudCover(current);
    // Serialize only PDF.js/web rendering. Recheck metadata after waiting:
    // the catalog may have supplied a cloud cover in the meantime.
    let restoreAfter;
    const renderJob=coverQueue.catch(()=>{}).then(async()=>{
    const {coverStatuses={}}=await chrome.storage.local.get('coverStatuses');
    const current=await records.get(book.id);
    if(!current?.tracked||current.url!==book.url)return;
    if(await cloudAvailable(current)){restoreAfter=current;return;}
    if (!force && ['ready', ...(web ? ['web-fallback'] : [])].includes(coverStatuses[book.id]?.state)
        && !shouldRecoverCover(coverStatuses[book.id],{missingPageCount:missingCoverPageCount(current,coverStatuses[book.id])})) return;
    const previous=coverStatuses[book.id];
    let pageCount=current.pdfMetadata?.url===book.url?current.pdfMetadata.pageCount:previous?.url===book.url?previous.pageCount:undefined;
    const metadata=()=>!web&&Number.isSafeInteger(pageCount)&&pageCount>0?{pageCount,url:book.url}:{};
    try {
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
          coverWatchdogs.set(jobId,{report(progress){
            const previousCount=watchdog.pageCount;
            watchdog.report(progress);
            if(!web&&previousCount===undefined&&watchdog.pageCount!==undefined){
              pageCount=watchdog.pageCount;
              // Publish document metadata before costly thumbnail rendering completes.
              void setCoverStatus(book.id,{state:'rendering',...metadata()},book.url).catch(reportError);
            }
          }});
        });
        const render=renderInOffscreen(book,jobId,!web&&!pageCount,cloud?.url);
        result=await Promise.race([render,timeout]);
        if(!result?.ok)throw Object.assign(new Error(result?.error||'第一页封面渲染失败'),{pageCount:result?.pageCount});
        pageCount=result.pageCount??watchdog.pageCount??pageCount;
      } catch (error) {
        pageCount=error.pageCount??watchdog?.pageCount??pageCount;
        if (error.message === '封面生成超时') {
          await chrome.offscreen.closeDocument().catch(() => {});
        }
        throw error;
      } finally { watchdog?.stop();coverWatchdogs.delete(jobId); }
      const retained = await setCoverStatus(book.id, { state: web && !result.rich ? 'web-fallback' : 'ready',...metadata() },book.url);
      // A removal during rendering must not resurrect a cached webpage cover.
      if (!retained && web && result.rich) {
        await chrome.runtime.sendMessage({namespace:'weblibrary-offscreen', type:'remove-cover', bookId:book.id,accessId:services.lease.accessId});
      }
    } catch (error) {
      await setCoverStatus(book.id, {
        state: web ? 'web-fallback' : 'error',
        error: error?.message || '封面生成失败',
        at: Date.now(),...metadata()
      },book.url);
    }
    });
    coverQueue=renderJob.catch(()=>{});
    await renderJob;
    if(restoreAfter)await restoreCloudCover(restoreAfter);
  })().finally(() => coverJobs.delete(book.id));
  coverJobs.set(book.id, job);
  return job;
}

// Cloud-restored records need locally generated covers, just like enrollments.
function libraryChanged(changes,area){
  if(area!=='local'||!schemaReady||services.signal.aborted)return;
  const settings=changes[CLOUD_KEY];
  const reset=changes.libraryReset||settings?.newValue?.readingReset?.version!==settings?.oldValue?.readingReset?.version;
  if(reset){
    readerHandoffs.clear();
    cacheTransfer.clear();
    void clearPdfCache(readerAccessId);
  }
  if(changes.libraryReset){void recoverCovers().catch(reportError);return;}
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
  for(const [key,{oldValue,newValue:book}] of Object.entries(changes)){
    if(!key.startsWith(BOOK_PREFIX))continue;
    if(!reset&&oldValue?.tracked&&recordKind(oldValue)==='pdf'&&(!book?.tracked||book.firstOpenedAt!==oldValue.firstOpenedAt)){
      cacheTransfer.clear(oldValue.id);
      void clearPdfCache(readerAccessId,oldValue.id);
    }
    if(book?.tracked){
      if(book.cloudPdfMetadata?.coverId&&oldValue?.cloudPdfMetadata?.coverId!==book.cloudPdfMetadata.coverId){
        Promise.resolve(coverJobs.get(book.id)).catch(()=>{}).then(async()=>{
          await scheduleCover(book,{force:true});
        }).catch(()=>{});
      }else if(book.url&&oldValue?.url!==book.url)scheduleCover(book).catch(reportError);
    }
  }
}
listen(chrome.storage.onChanged,(changes,area)=>{
  const prefix=libraryStorageKey(services.lease.owner,'');
  libraryChanged(Object.fromEntries(Object.entries(changes).filter(([key])=>key.startsWith(prefix)).map(([key,value])=>[key.slice(prefix.length),value])),area);
});
// The router dispatches native events; committed IDB events are already
// scoped to this controller and must be subscribed directly.
services.lease.onChanged?.addListener(libraryChanged);
removers.push(()=>services.lease.onChanged?.removeListener(libraryChanged));
listen(chrome.permissions.onAdded,() => {
  // When the user explicitly enables optional website access, retry
  // previously enrolled records without depending on the popup remaining open.
  ready.then(()=>records.list()).then(({ books = [] }) => {
    for (const book of books) {
      if (!book.tracked) continue;
      // Permission can arrive while the original job is marking itself denied.
      const existing = coverJobs.get(book.id);
      Promise.resolve(existing).catch(() => {}).then(() => scheduleCover(book)).catch(reportError);
    }
  }).catch(reportError);
});

const queue=createPriorityQueue();
function serialWrite(fn,options){return queue.run(async signal=>{await ready;await assertActive();const result=await fn(AbortSignal.any([signal,services.signal]));await assertActive();return result;},options);}
let settingsRefresh=null;
function scheduleSettingsRefresh({onlyMissing=false}={}){
  if(!settingsRefresh)settingsRefresh=serialWrite(async signal=>{
    await ready;
    const scope=await pdfStorage.sessionScope();
    if(!scope)return;
    const {[CLOUD_KEY]:before}=await chrome.storage.local.get(CLOUD_KEY);
    if(onlyMissing&&before?.settingsScope===scope&&typeof before.mode==='string')return;
    const result=await cloudProgress.refreshSettings(AbortSignal.any([signal,AbortSignal.timeout(10000)]));
    const {[CLOUD_KEY]:after}=await chrome.storage.local.get(CLOUD_KEY);
    if(after?.readingReset&&!after.readingReset.clearing&&
      (before?.readingReset?.version!==after.readingReset.version||before?.readingReset?.clearing)){
      void scheduleActivitySync({force:true});
      if(after.mode==='orna_cloud')void scheduleLibrarySync().catch(()=>{});
    }
    // The authoritative settings refresh updates the persisted, scoped snapshot.
    // A legacy server without the additive limits contract retains its old
    // periodic sync behavior (local archive enablement still has its callback).
    if(after?.settingsScope===scope&&after.mode==='orna_cloud'&&after.entitlementLimits&&
      (before?.settingsScope!==scope||before.userId!==after.userId||
        before.mode!=='orna_cloud'||limitsExpanded(before.entitlementLimits,after.entitlementLimits)||
        after.localEnabled&&!before.localEnabled||after.onlineArchiveEnabled&&!before.onlineArchiveEnabled))
      void scheduleLibrarySync().catch(()=>{});
    return result;
  },{background:true}).catch(()=>{}).finally(()=>{settingsRefresh=null;});
  return settingsRefresh;
}
async function readingFreshness(book,scope,snapshot){
  const {[CLOUD_KEY]:cfg}=snapshot??await chrome.storage.local.get(CLOUD_KEY);
  const settings=Boolean(scope&&cfg?.settingsScope===scope&&typeof cfg.mode==='string');
  if(!settings)return {settings:false};
  if(cfg.mode!=='orna_cloud'||cloudLocalPdf(book)&&!cfg.localEnabled)return {settings:true,disabled:true};
  const key=await recordKey(cfg.userId,book),known=cfg.known?.[key];
  return {settings:true,dirty:known?.page!==book.progress?.page};
}

let schemaReady=false;
async function init() {
  const version=await schemaReadyPromise;
  await assertActive();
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
  schemaReady=true;
  return version;
}
const ready = init().catch(error => {
  console.error('Orna initialization failed:', error);
  throw error;
});

// Reconcile old renderer failures and jobs interrupted by an extension reload.
async function recoverCovers() {
  await ready;await assertActive();
  const {coverStatuses={}}=await chrome.storage.local.get('coverStatuses');
  // Release the account lock between batches. Edits and foreground queries
  // can proceed while this best-effort pass inspects the remaining records.
  let after=-1,backfilled=false;
  do{
    if(services.signal.aborted)return;
    const {books=[],next=null}=services.lease.recoveryBatch
      ?await services.lease.recoveryBatch(after,512):await records.list();
    after=next;
    if(!backfilled&&books.some(book=>promoteReadingStatus(book)!==book)){
      // Recheck current values under the write queue before a legacy backfill.
      await serialWrite(async()=>{
        const {books:latest=[]}=await records.list();
        const updated=latest.map(book=>promoteReadingStatus(book));
        if(updated.some((book,i)=>book!==latest[i]))await records.replace(updated,{},latest);
      },{background:true});
      backfilled=true;
    }
    await recoverBatch(books,coverStatuses);
  }while(after!==null);
}
async function recoverBatch(books,coverStatuses){
  // scheduleCover revalidates each book before it joins the renderer queue.
  // Bound those probes too, or startup can starve foreground page reads.
  const pending=books.values();
  async function recoverNext(){
    for(const book of pending){
      if(services.signal.aborted)return;
      if(!book.tracked)continue;
      const status=coverStatuses[book.id];
      const recover=recordKind(book)==='web'
        ?!['ready','web-fallback'].includes(status?.state)
        :book.cloudPdfMetadata?.coverId||shouldRecoverCover(status,{missingPageCount:missingCoverPageCount(book,status)});
      if(recover)await scheduleCover(book).catch(reportError);
    }
  }
  await Promise.all(Array.from({length:4},recoverNext));
}
ready.then(recoverCovers).catch(reportError);
async function updateKnownTab(tab) {
  const raw = tab?.url || tab?.pendingUrl;
  // The public cloud notice is not a visit. A visible Reader reports
  // its own binding after paint, including when the user returns to it.
  if(cloudReaderKey(raw)||!describeRecordUrl(raw))return;
  await serialWrite(async () => {
    await ready;
    const book=await records.findTracked(raw);
    if(book?.tracked)await records.update({...book,lastOpenedAt:Date.now()},book);
  });
}

async function currentEnrollment(message,invalid){
  const tab=await chrome.tabs.get(message.tabId);
  const target=await describeCurrentTab(chrome,tab,readerAccessId);
  if(!target)throw new Error(invalid);
  if((message.expectedUrl!==undefined&&message.expectedUrl!==target.url)||
     (message.expectedKind!==undefined&&message.expectedKind!==target.kind))throw new Error('页面已变化，请刷新后重试。');
  if(target.kind==='pdf'&&!normalizePdfUrl(target.url)){
    // The tab may have navigated while waiting for the live MIME frame.
    await assertActive();
    const current=await chrome.tabs.get(tab.id);
    if(mimeRecordUrl(current,target.url)!==target.url)throw new Error('页面已变化，请刷新后重试。');
  }
  return {tab,input:{...target,title:deriveRecordTitle(tab,target)}};
}
function readerContext(tabId){
  return Promise.all([scopedReaderAllowed(chrome.storage.local),chrome.tabs.get(tabId)]);
}
async function handleAction(message,signal,receivedAt=performance.now(),sender,preflight) {
  await ready;
  switch (message.type) {
    case 'reader-painted':
    case 'reader-annotations':
    case 'reader-open':
    case 'reader-state':
    case 'reader-progress': {
      if(!Number.isInteger(sender?.tab?.id))throw Error('Reader source changed');
      const [allowed,tab]=await (preflight??readerContext(sender.tab.id));
      if(!allowed)throw Error('Reader is not enabled for this account');
      const key=cloudReaderKey(message.sourceUrl);
      let book;
      if(key){
        if(!tabHasKey(tab,key)||!tabHasKey(sender.tab,key))throw Error('Reader source changed');
        book=await cloudBook(key);
        if(!book)throw Error('Reader source changed');
      }else{
        const url=mimeRecordUrl(tab,message.sourceUrl);
        if(!url||mimeRecordUrl(sender.tab,message.sourceUrl)!==url)throw Error('Reader source changed');
        book=await records.findTracked(url);
        if(book?.url!==url)return {tracked:false};
      }
      if(message.type==='reader-annotations'){
        if(!book?.tracked||recordKind(book)!=='pdf'||message.recordId!==book.id||
           message.createdAt!==(book.firstOpenedAt??0))return {ok:false,error:'unavailable'};
        return annotations.handle(book,message).catch(()=>({ok:false,error:'storage'}));
      }
      if(!book?.tracked||recordKind(book)!=='pdf')return {tracked:false};
      if(message.type==='reader-state'||message.type==='reader-open'){
        if(!key)return {tracked:true,recordId:book.id,createdAt:book.firstOpenedAt??0,page:book.progress?.page,title:book.title};
        const pending=readerHandoffs.take(key,book);
        // These checks are independent reads. Confirm the current session
        // again after choosing the handoff or obtaining a fresh grant.
        const [scope,preferred]=pending?await Promise.all([pdfStorage.sessionScope(),pdfStorage.preferredKey(book)]):[];
        const usePending=pending&&pending.scope===scope&&preferred===key;
        const cloud=usePending?pending:await pdfStorage.open(book,{signal:AbortSignal.any([signal,AbortSignal.timeout(3000)])});
        if(!cloud||cloud.key!==key)throw Error('无法读取 PDF。');
        const [confirmed,latest,stillAllowed]=await Promise.all([
          pdfStorage.sessionScope(),chrome.tabs.get(tab.id),scopedReaderAllowed(chrome.storage.local)
        ]);
        if(cloud.scope!==confirmed)throw Error('无法读取 PDF。');
        if(!tabHasKey(latest,key)||!stillAllowed)throw Error('Reader source changed');
        await assertActive();
        const opening=message.type==='reader-open';
        return {tracked:true,recordId:book.id,createdAt:book.firstOpenedAt??0,page:book.progress?.page,title:book.title,
          ...(opening?{grant:{allowed:true,signedIn:true,accessId:readerAccessId},
            cacheTicket:usePending?cacheTransfer.offer(tab.id,book,cloud,message.cacheNonce):undefined}:{}),
          downloadUrl:cloud.url,sourceKind:'cloud',...(cloud.cacheVersion?{cacheVersion:cloud.cacheVersion}:{})};
      }
      if(message.recordId!==book.id||message.createdAt!==(book.firstOpenedAt??0))return {tracked:false};
      if(message.type==='reader-painted'){
        if(!key||tab.active===false)return {tracked:false};
        await records.update({...book,lastOpenedAt:Date.now()},book);
        return {tracked:true,recordId:book.id};
      }
      const observed=readerProgress(book,message.page,message.operationAt);
      const next=observed===book?book:promoteReadingStatus(observed,book);
      if(next!==book){
        await records.update(next,book);
        cloudLifecycle.mark([book.id]);
      }
      return {tracked:true,recordId:book.id};
    }
    case 'resolve-pdf-reader': {
      const tab=await chrome.tabs.get(message.tabId);
      if(!tab?.active||tab.url!==message.expectedUrl)return {reader:null};
      const key=cloudReaderKey(tab.url);
      if(!key||!await scopedReaderAllowed(chrome.storage.local))return {reader:null};
      const book=await cloudBook(key),latest=await chrome.tabs.get(tab.id);
      if(!book?.tracked||recordKind(book)!=='pdf'||!latest.active||latest.url!==tab.url||latest.pendingUrl)return {reader:null};
      return {reader:{bookId:book.id}};
    }
    case 'refresh-reading-activity': {
      // Return immediately: the page uses the durable local snapshot.
      void scheduleActivitySync();
      return {};
    }
    case 'refresh-cloud-progress': {
      try{await cloudProgress.sync({all:true,signal:AbortSignal.any([signal,AbortSignal.timeout(15000)])});}
      catch{/* Local records remain usable offline. */}
      return {};
    }
    case 'open-record': {
      const timings={queueMs:Math.round(performance.now()-receivedAt)};
      const finish=()=>{timings.totalMs=Math.round(performance.now()-receivedAt);console.debug('[Orna] Continue reading',timings);return {opened:true,timings};};
      const existing=await records.get(message.bookId);
      if(!existing?.tracked)throw Error('记录不存在。');
      if(!existing.url&&!cloudLocalPdf(existing))throw Error('本地 PDF 源路径不可用。');
      const online=Boolean(cloudPdfUrl(existing)||cloudLocalPdf(existing));
      const loginScope=online?await pdfStorage.sessionScope():null;
      const useCloud=online&&Boolean(loginScope);
      const route=recordKind(existing)==='pdf'?{accessId:readerAccessId,cloudKey:useCloud?await pdfStorage.preferredKey(existing):null}:undefined;
      if(await focusOpenRecord(existing,chrome,assertActive,route)){timings.reusedTab=true;return finish();}
      let freshness={settings:false},needsSync=false,cloud=null,earlyTab,book;
      if(useCloud){
        freshness=await readingFreshness(existing,loginScope);
        timings.settingsCache=freshness.settings;
        // A newly enrolled/restored record may have neither a local page nor
        // settings yet. Give this one cold start a bounded chance to restore
        // the remote page; a known local page never waits for settings.
        if(!freshness.settings&&(!existing.url||!Number.isSafeInteger(existing.progress?.page))){
          await cloudProgress.status(AbortSignal.timeout(650));
          freshness=await readingFreshness(existing,loginScope);
        }
        if(!freshness.settings)scheduleSettingsRefresh({onlyMissing:true});
        else if(!freshness.disabled&&await pdfStorage.sessionScope()===loginScope){
          // Both read endpoints enforce their own server-side authorization.
          // Signing has no progress dependency; start both using the same
          // account snapshot. Only the progress path mutates record state.
          const progressStart=performance.now(),signingStart=performance.now();
          const catalogReady=Promise.withResolvers();
          const progress=cloudProgress.sync({bookIds:[existing.id],pullOnly:true,onCatalogReady:()=>catalogReady.resolve(true),
            signal:AbortSignal.timeout(Number.isSafeInteger(existing.progress?.page)?650:1500)})
            .finally(()=>{catalogReady.resolve(false);timings.progressMs=Math.round(performance.now()-progressStart);});
          const signing=pdfStorage.open(existing,{signal:AbortSignal.timeout(3000)})
            .finally(()=>{timings.signingMs=Math.round(performance.now()-signingStart);});
          // Only an online original provides a reliable fallback if signing
          // fails. A restored local PDF may have no path or file permission.
          // Reader-state still waits for the confirmed page and private grant.
          const navigation=route?.cloudKey&&cloudPdfUrl(existing)?catalogReady.promise.then(async allowed=>{
            if(!allowed)return null;
            if(!await scopedReaderAllowed(chrome.storage.local))throw Error('Orna Reader 已关闭。');
            await assertActive();
            return chrome.tabs.create({url:cloudReaderUrl(route.cloudKey)});
          }):null;
          // Navigation and the fresh signed version can precede progress.
          // Read only local bytes while the MIME document starts. Delivery
          // still waits for the final book, route and session checks below.
          if(navigation)void Promise.all([navigation,signing]).then(async([tab,source])=>{
            if(!tab||!source?.cacheVersion||source.key!==route.cloudKey||source.scope!==loginScope)return;
            if(!await scopedReaderAllowed(chrome.storage.local))return;
            await assertActive();
            cacheTransfer.prepare(tab.id,existing,source,verified=>prepareCachedPdf(readerAccessId,existing,source,verified));
          }).catch(()=>{});
          const [pulled,signed,opened]=await Promise.allSettled([progress,signing,navigation]);
          if(opened.status==='rejected')throw opened.reason;
          if(opened.value)earlyTab={id:opened.value.id,url:cloudReaderUrl(route.cloudKey)};
          const state=pulled.status==='fulfilled'?pulled.value.state:null;
          needsSync=state!=='enabled'&&state!=='disabled';
          // Read the settled page and sync baseline in one scoped snapshot.
          const key=bookKey(existing.id);
          const snapshot=await chrome.storage.local.get([key,CLOUD_KEY]);
          book=snapshot[key];
          if(!book?.tracked)throw Error('记录不存在。');
          freshness=await readingFreshness(book,loginScope,snapshot);
          // Never use a signed URL if progress rejected the account/mode,
          // or if the account/cache changed while the requests were in flight.
          if(signed.status==='fulfilled'&&freshness.settings&&!freshness.disabled&&
             !['mode-changed','account-changed','signed-out','disabled','unsupported'].includes(state))cloud=signed.value;
        }
        if(freshness.dirty||needsSync)cloudLifecycle.mark([existing.id]);
      }
      timings.progressMs??=0;
      timings.signingMs??=0;
      book??=await records.get(message.bookId);
      if(!book?.tracked)throw Error('记录不存在。');
      if(cloud){
        // Recheck both bindings against the settled book before publishing
        // a handoff, including a credential change during the page pull.
        const [scope,key]=await Promise.all([pdfStorage.sessionScope(),pdfStorage.preferredKey(book)]);
        if(scope!==loginScope||cloud.scope!==scope||key!==cloud.key)cloud=null;
      }
      if(route)route.cloudKey=cloud?.key;
      if(!earlyTab&&await focusOpenRecord(book,chrome,assertActive,route)){timings.reusedTab=true;return finish();}
      if(!cloud&&!book.url)throw Error('本地源路径和云端 PDF 均不可用。');
      let url=book.url;
      if(recordKind(book)==='pdf'){
        if(!await scopedReaderAllowed(chrome.storage.local))throw Error('Orna Reader 已关闭。');
        // A private cloud ticket must never appear in history or the omnibox.
        if(cloud){
          readerHandoffs.put(cloud.key,book,cloud);
          url=cloudReaderUrl(cloud.key);
        }else{
          url=normalizePdfUrl(book.url,{allowSuffixlessOnline:true});
          if(!url)throw Error('无法读取 PDF。');
          if(url.startsWith('file:')&&!await hasFileSchemeAccess(chrome))
            throw Error('请在浏览器扩展详情中开启「允许访问文件网址」。');
        }
      }
      await assertActive();
      if(earlyTab){
        if(url===earlyTab.url)return finish();
        // Fall back in place only while this navigation still owns the tab.
        const tab=await chrome.tabs.get(earlyTab.id).catch(()=>null);
        if(tab&&(tab.pendingUrl||tab.url)===earlyTab.url)await chrome.tabs.update(tab.id,{url});
      }else await chrome.tabs.create({url});
      return finish();
    }
    case 'enroll-current': {
      const {tab,input}=await currentEnrollment(message,'当前标签页不支持收藏，请打开网页或 PDF。');
      const result=await addBook(input,message.shelfId);
      return {...result,readerOpened:await openEnrolledReader(tab,result.book)};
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
        (missing&&Boolean(book.cloudPdfMetadata?.coverId))||shouldRecoverCover(status,{missing,missingPageCount:missingCoverPageCount(book,status)});
      if (message.type === 'recover-cover' && !recover) {
        return { queued: false };
      }
      scheduleCover(book, { force: true }).catch(reportError);
      return { queued: true };
    }
    case 'rename-record': {
      const book=await records.get(message.bookId);
      const books=book?[book]:[];
      const next=renameRecord(books,message.bookId,message.title);
      if(next!==books&&next[0])await records.update(stampRecordFields(next[0],book),book);
      return {updated:true};
    }
    case 'set-reading-status': {
      const book=await records.get(message.bookId);
      const books=book?[book]:[];
      const next=updateReadingStatus(books,message.bookId,message.status,Date.now());
      if(next!==books&&next[0])await records.update(stampRecordFields(next[0],book),book);
      return {updated:true};
    }
    case 'move-book': {
      const {shelves=[]}=await chrome.storage.local.get('shelves');
      if(!shelves.some(s=>s.id===message.shelfId))throw Error('类别不存在。');
      const book=await records.get(message.bookId);
      if(!book)throw Error('书籍不存在。');
      await records.update(stampRecordFields({...book,shelfId:message.shelfId},book),book);
      return { moved: true };
    }
    case 'rename-category': {
      const { shelves = [] } = await chrome.storage.local.get('shelves');
      const next = renameCategory(shelves, message.shelfId, message.name);
      if (next !== shelves) await chrome.storage.local.set({ shelves: next.map(c=>stampCategoryName(c,shelves.find(old=>old.id===c.id))) });
      return { renamed: true };
    }
    case 'delete-category': {
      const { shelves = [], books = [] } = await records.list(['shelves']);
      const next = deleteCategory(shelves, books, message.shelfId);
      const deletion=await cloudLibrary.deletionPatch({shelves:shelves.filter(s=>s.id===message.shelfId)});
      await records.replace(stampRecordChanges(next.books,books),{shelves:next.shelves,...deletion},books);
      return { moved: next.moved };
    }
    case 'create-category': {
      const name = validateCategoryName(message.name);
      const { shelves = [] } = await chrome.storage.local.get('shelves');
      assertCategoryUnique(shelves, name);
      const category = stampCategoryName({ id: crypto.randomUUID(), name });
      await chrome.storage.local.set({ shelves: [...shelves, category] });
      return { category };
    }
    case 'create-category-and-enroll': {
      // Resolve and validate the URL BEFORE writing either category or record.
      // Both changes commit in the same database transaction.
      const name = validateCategoryName(message.name);
      let input,currentTab;
      if (message.url !== undefined) {
        const descriptor = describeRecordUrl(message.url);
        if (!descriptor) throw new Error('链接无效，类别和记录均未创建。');
        if (descriptor.url.startsWith('file:') && !await hasFileSchemeAccess(chrome)) throw new Error('请在浏览器扩展详情中开启「允许访问文件网址」。');
        input = { ...descriptor, title: message.title };
      } else {
        ({tab:currentTab,input}=await currentEnrollment(message,'当前标签页不支持收藏，类别和记录均未创建。'));
      }
      const category = stampCategoryName({ id: crypto.randomUUID(), name });
      const result = await addBook(input,null,category);
      return {category,...result,readerOpened:await openEnrolledReader(currentTab,result.book)};
    }
    default:
      throw new Error('未知操作。');
  }
}

async function openEnrolledReader(tab,book){
  try{return await bindEnrolledPdf({api:chrome,tab,book,assertActive});}
  catch(error){reportError(error);return false;} // enrollment already committed
}

function addBook(input,shelfId,category) {
  return records.enroll(input.url,(previous,shelves)=>{
    if(category)assertCategoryUnique(shelves,category.name);
    const target=category?.id??(shelves.some(s=>s.id===shelfId)?shelfId:DEFAULT_SHELF);
    if(previous&&!category)return {book:previous};
    const book=previous?{...previous,shelfId:target}:createEnrolledBook(input,Date.now(),target);
    return {book:stampRecordFields(book,previous),...(category?{shelves:[...shelves,category]}:{})};
  });
}

listen(chrome.runtime.onInstalled,details => {
  serialWrite(async () => { await ready; await openWelcomeOnInstall(details,chrome); }).catch(reportError);
  if(details.reason==='install'||details.reason==='update'){scheduleSettingsRefresh({onlyMissing:true});syncCloudFallback().catch(()=>{});}
});

const enrollmentActions=new Set(['enroll-current','enroll-link','enroll-online','create-category-and-enroll']);
const libraryMutations=new Set([...enrollmentActions,'create-category','rename-category','delete-category','rename-record','set-reading-status','move-book','remove-book']);
let libraryTimer=null;
async function scheduleLibrarySync(){
  await ready;
  if(!(await chrome.storage.local.get(ACCOUNT_KEY))[ACCOUNT_KEY])return;
  if(libraryTimer!==null)clearTimeout(libraryTimer);
  libraryTimer=setTimeout(()=>{libraryTimer=null;syncCloudFallback().catch(()=>{});},500);
}
listen(chrome.runtime.onMessage,(message, _sender, sendResponse) => {
  if (!message || message.namespace !== 'weblibrary') return false;
  // Only a cloud MIME frame can request its first grant with its book state.
  // The controller supplies the session identity after the live route checks.
  const opening=message.type==='reader-open';
  if(opening){
    if(!isMimeSender(_sender,chrome))return false;
    if(message.accessId!==undefined||services.lease.owner==='guest'||!cloudReaderKey(message.sourceUrl)){
      sendResponse({ok:false,error:'Reader source changed'});return false;
    }
  }else if(!trustedScopedMessage(message,_sender)){sendResponse({ok:false,error:'Account library scope changed'});return false;}
  if(['reader-state','reader-progress','reader-annotations','reader-painted'].includes(message.type)&&!isMimeSender(_sender,chrome))return false;
  if(message.type==='resolve-pdf-reader'&&(_sender.id!==chrome.runtime.id||_sender.url!==chrome.runtime.getURL('src/popup.html')))return false;
  const receivedAt=performance.now();
  const foreground=opening||enrollmentActions.has(message.type)||message.type==='open-record'||
    message.type==='reader-annotations'&&message.action!=='read';
  // Only start independent reads here. The book, progress and single-use
  // grant still follow the shelf open, with live checks before delivery.
  const preflight=opening?readerContext(_sender.tab.id).catch(()=>[]):undefined;
  serialWrite(signal=>handleAction(message,signal,receivedAt,_sender,preflight),{foreground,background:message.type==='refresh-cloud-progress'})
    .then(async result => {
      await assertActive();
      sendResponse({ ok: true, ...result });
      if(libraryMutations.has(message.type))scheduleLibrarySync().catch(()=>{});
      if (result.book) {
        scheduleCover(result.book).catch(reportError);
        if(recordKind(result.book)==='pdf')serialWrite(async signal=>{
          signal.throwIfAborted();
          if(cloudPdfUrl(result.book)||cloudLocalPdf(result.book))await cloudProgress.sync({bookIds:[result.book.id],signal});
        },{background:true}).catch(()=>{});
      }
    })
    .catch(error => sendResponse({ ok: false, error: error.message || String(error) }));
  return true;
});

listen(chrome.tabs.onUpdated,(_tabId, changes, tab) => {
  if (changes.url || changes.status === 'complete') updateKnownTab(tab).catch(reportError);
});
listen(chrome.tabs.onActivated,async ({ tabId }) => {
  try { await updateKnownTab(await chrome.tabs.get(tabId)); } catch { /* tab closed */ }
});
listen(chrome.tabs.onRemoved,()=>{cloudLifecycle.flush().catch(()=>{});});
listen(chrome.runtime.onStartup,()=>{scheduleSettingsRefresh();syncCloudFallback().catch(()=>{});});
// Best effort when the worker is alive; the alarm retries if it was suspended.


async function readingTick() {
  // A bounded foreground estimate; discard suspended, switched and idle intervals.
  if (!chrome.idle?.queryState || !chrome.storage.session) return;
  await ready;
  const now=Date.now(),focusedWindow=await chrome.windows.getLastFocused();
  let url=null,tabId=null;
  if(focusedWindow?.focused&&await chrome.idle.queryState(60)==='active'){
    const [tab]=await chrome.tabs.query({active:true,windowId:focusedWindow.id});
    if(tab?.status==='complete'&&!tab.pendingUrl){url=tab.url;tabId=tab.id;}
  }
  const key=cloudReaderKey(url);
  const active=key?await cloudBook(key):url&&await records.findTracked(url);
  const accessId=services.lease.accessId;
  const pdf=active?.tracked&&recordKind(active)==='pdf';
  const readerPeriod=pdf&&await scopedReaderAllowed(chrome.storage.local)
    ?await readerForegroundPeriod(chrome.runtime,tabId,accessId,active):null;
  const bookId=active?.tracked&&(!pdf||readerPeriod)?active.id:null;
  const {readingSample}=await chrome.storage.session.get('readingSample');
  const sample={bookId,tabId,time:now,accessId,...(readerPeriod?{readerPeriod}:{})};
  await chrome.storage.session.set({readingSample:sample});
  const elapsed=readingSampleInterval(readingSample,sample);
  if(elapsed<2)return;
  const changed=await serialWrite(async()=>{
    const current=await records.get(bookId);
    if(!current?.tracked||current.firstOpenedAt!==active.firstOpenedAt)return;
    const sinceReset=current.readingStatusReset?.at;
    const activeElapsed=sinceReset?Math.min(elapsed,Math.max(0,(now-sinceReset)/1000)):elapsed;
    const patch=services.lease.owner==='guest'?{}:await prepareReadingTick(services.storage,now,elapsed);
    // Reader only needs enough local evidence to promote an unread record.
    // Recency continues independently of the promotion threshold.
    const seconds=current.readSeconds||0;
    const remaining=READING_THRESHOLD_SECONDS+(current.readingStatusReset?.seconds||0)-seconds;
    const evidence=pdf
      ?(current.readingStatus==='reading'||current.readingStatus==='finished'?0:Math.min(activeElapsed,remaining))
      :activeElapsed;
    const book=activeElapsed>=2?{...current,lastReadAt:Math.max(current.lastReadAt||0,now),
      ...(evidence>0?{readSeconds:seconds+Math.round(evidence)}:{})}:current;
    const next=stampRecordFields(promoteReadingStatus(book,current,now),current,now);
    await records.update(next,current,patch);
    return next.lastReadAt!==current.lastReadAt;
  });
  // One incremental library sync per accepted sample. The regular alarm
  // retries interrupted writes. Avoid a progress or PDF scan on every tick.
  if(changed&&services.lease.owner!=='guest'&&libraryTimer===null){
    void serialWrite(signal=>cloudProgress.sync({catalogOnly:true,signal:AbortSignal.any([signal,AbortSignal.timeout(15000)])}),
      {background:true}).catch(()=>{});
  }
}

listen(chrome.runtime.onMessage,(message,sender,reply)=>{
  if(message?.namespace!=='orna-pdf-storage'||!['snapshot','retry'].includes(message.type)||sender.id!==chrome.runtime.id||!sender.url?.startsWith(chrome.runtime.getURL('src/')))return false;
  if(!trustedScopedMessage(message,sender)){reply({ok:false});return false;}
  ready.then(()=>assertActive()).then(()=>message.type==='retry'?pdfStorage.retry(message.bookId):pdfStorage.snapshot().then(({records})=>({records}))).then(async result=>{await assertActive();reply({ok:true,...result});}).catch(()=>reply({ok:false}));
  return true;
});
let manualCloudSync=null;
listen(chrome.runtime.onMessage,(message,sender,reply)=>{
  if(message?.namespace!=='orna-cloud'||sender.id!==chrome.runtime.id||!sender.url?.startsWith(chrome.runtime.getURL('src/')))return false;
  if(!['status','snapshot','attach','sync','consent'].includes(message.type))return false;
  if(!trustedScopedMessage(message,sender)){reply({ok:false});return false;}
  ready.then(()=>assertActive()).then(()=>{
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
    return result;
  }).then(async value=>{await assertActive();reply({ok:true,...value});
    if(['sync','consent','attach'].includes(message.type)){flushAnnotations();void scheduleActivitySync({force:true});}
  }).catch(()=>reply({ok:false}));
  return true;
});
listen(chrome.alarms.onAlarm,alarm => {
  if(alarm.name===CLOUD_ALARM)syncCloudFallback().catch(()=>{});
  if(alarm.name===SETTINGS_ALARM)ready.then(()=>scheduleSettingsRefresh()).catch(()=>{});

  if (alarm.name === ALARM_NAME) {
    void services.lease.reconcile?.().catch(reportError);
    return readingTick().catch(reportError);
  }
});




const onLogin=()=>{scheduleSettingsRefresh();syncCloudFallback().catch(()=>{});};
const online=()=>{void ready.then(()=>scheduleSettingsRefresh()).then(()=>syncCloudFallback()).catch(()=>{});};
const dispose=()=>{
  annotations.dispose();
  services.dispose();
  if(libraryTimer!==null)clearTimeout(libraryTimer);
  for(const remove of removers)remove();
};
return {ready,onLogin,online,dispose,assertActive,accessId:services.lease.accessId,scheduleSettingsRefresh,scheduleLibrarySync,scheduleCover};
}

export async function createScopedLibraryController(browser,accountClient,{schemaReadyPromise=Promise.resolve(1),register,fetcher=fetch,cache,openLibrary}={}){
  let controller;
  const services=await createAccountLibraryServices(browser,accountClient,{
    fetcher,cache,openLibrary,
    onSettingsInvalidated:()=>controller?.scheduleSettingsRefresh(),
    onLocalEnabled:()=>controller?.scheduleLibrarySync().catch(()=>{}),
    onMissingCount:book=>controller?.scheduleCover(book,{force:true}).catch(()=>{})
  });
  controller=createLibraryController(services,{schemaReadyPromise,register});
  return {...controller,services};
}
