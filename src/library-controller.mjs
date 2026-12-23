import {createPdfAnnotations} from './pdf-annotations.mjs';
import {annotationChannel} from './reader/annotation-bridge.mjs';
import {scopedReaderAllowed} from './reader/runtime.mjs';
import {directReaderUrl,parseDirectReader,readerPage,createCloudReaderHandoffs} from './reader/route.mjs';
import {pageFromAnchor} from './reader/model.mjs';
import {readerSource,readerPermissionOrigin,switchEnrolledPdf} from './reader/source.mjs';
import {prepareReadingTick} from './cloud-reading-activity.mjs';
import {readingSampleInterval} from './reading-activity.mjs';
import {readerProgress} from './reader/progress.mjs';
import {limitsExpanded} from './cloud-entitlements.mjs';
import {hasFileSchemeAccess,browserKind} from './browser/identity.mjs';
import {PDF_STORAGE_KEY} from './cloud-pdf-storage.mjs';
import {cloudPdfUrl,cloudLocalPdf,CLOUD_KEY,recordKey} from './cloud-progress.mjs';
import {changedOnlineIds,createCloudLifecycle} from './cloud-lifecycle.mjs';
import {ACCOUNT_KEY} from './account-client.mjs';
import {focusOpenRecord} from './open-record.mjs';
import {createPriorityQueue} from './priority-queue.mjs';
import {getBrowserAdapter} from './browser/index.mjs';
import {armRestore,readingUrl,sampleReaderDestination} from './native-progress.mjs';
import { openWelcomeOnInstall } from './welcome.mjs';
import { validateCategoryName, assertCategoryUnique, renameCategory, deleteCategory } from './category-management.mjs';
import { updateReadingStatus, promoteReadingStatus } from './reading-status.mjs';
import {stampRecordFields,stampRecordChanges,stampCategoryName} from './cloud-library.mjs';
/* Orna: opt-in reading metadata, native PDF page capture and approximate
   foreground time. Reader is used only for explicitly opened enrolled PDF records. */
import {
  normalizePdfUrl, cloudReaderPath, matchTrackedPdfTab, describeRecordUrl, deriveRecordTitle, findTrackedRecord, recordKind, enrollBook, touchTrackedBook, renameRecord
} from './core.mjs';
import { COVER_RENDERER_VERSION, shouldRecoverCover, missingCoverPageCount, cloudCoverPresentation } from './cover-state.mjs';
import {createCoverWatchdog} from './cover-transfer.mjs';

import {BOOK_PREFIX} from './record-store.mjs';
import {createAccountLibraryServices} from './account-library-services.mjs';
import {libraryStorageKey} from './account-library-storage.mjs';
import {validateCoverJob} from './cover-job-access.mjs';

// One independent controller owns a library's queues, native reader cache,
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
const readerBase=chrome.runtime.getURL('src/reader/reader.html');
const readerHandoffs=createCloudReaderHandoffs();
const readerRoute={base:readerBase,accessId:services.lease.accessId};
const annotations=createPdfAnnotations({
  store:services.annotationStore,storage:services.storage,authorizedFetch:services.authorizedFetch,
  serialize:fn=>serialWrite(fn),onSettingsInvalidated:()=>scheduleSettingsRefresh(),
  notify(id,fingerprint,error){
    if(services.signal.aborted)return;
    const channel=new BroadcastChannel(annotationChannel(readerRoute.accessId,id));
    channel.postMessage({fingerprint,error});
    channel.close();
  }
});
function flushAnnotations(){
  if(services.annotationStore&&services.lease.owner!=='guest')void annotations.flush().catch(reportError);
}
const ownReader=raw=>{const route=parseDirectReader(raw,readerBase);return route?.accessId===readerRoute.accessId?route:null;};
const cloudLifecycle=createCloudLifecycle(bookIds=>serialWrite(async signal=>{
  await ready;
  return cloudProgress.sync({bookIds,signal});
},{background:true}));
const visualProgress=getBrowserAdapter().visualProgress?.(chrome,{getScope:()=>pdfStorage.sessionScope(),onChanged:(before,next)=>cloudLifecycle.mark(changedOnlineIds(before,next))});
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
  if(changes.libraryReset||settings?.newValue?.readingReset?.version!==settings?.oldValue?.readingReset?.version){
    invalidateNativeCache();visualProgress?.invalidate();readerHandoffs.clear();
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
    if(key.startsWith(BOOK_PREFIX)&&book?.tracked){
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
listen(chrome.permissions.onRemoved,()=>visualProgress?.invalidate());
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
  const { books = [], coverStatuses = {} } = await records.list(['coverStatuses']);
  // Backfill old inferred/synced unread records and refresh persisted status
  // indexes. Keep this off the foreground open-record path.
  if(books.some(book=>promoteReadingStatus(book)!==book)){
    await serialWrite(async()=>{
      const {books:latest=[]}=await records.list();
      const next=latest.map(book=>promoteReadingStatus(book));
      if(next.some((book,i)=>book!==latest[i]))await records.replace(next,{},latest);
    },{background:true});
  }
  for (const book of books) {
    const status=coverStatuses[book.id];
    const recover=recordKind(book)==='web'?!['ready','web-fallback'].includes(status?.state):Boolean(book.cloudPdfMetadata?.coverId)||shouldRecoverCover(status,{missingPageCount:missingCoverPageCount(book,status)});
    if (book.tracked && recover) {
      scheduleCover(book).catch(reportError);
    }
  }
}
ready.then(recoverCovers).catch(reportError);
async function updateKnownTab(tab) {
  const raw = tab?.url || tab?.pendingUrl;
  const direct=ownReader(raw);
  if (!direct&&!describeRecordUrl(raw)&&!cloudReaderPath(raw)) return;
  await serialWrite(async () => {
    await ready;
    const { books = [] } = await records.list();
    const url=direct?books.find(b=>b.id===direct.bookId&&b.tracked)?.url:raw;
    const next = touchTrackedBook(books, url, Date.now());
    if (next !== books) await records.replace(next,{},books);
  });
}

// All capture and restore writes share the existing serialized queue.
// Profile discovery is automatic and local; failure never changes a page.
const directReaderActive=()=>scopedReaderAllowed(chrome.storage.local);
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
    db=await native.discover(books,{api:chrome,signal});
    if(!db){if(epoch===nativeEpoch)nativeCache=null;return {sampled:false,updated:0};}
    const samples=await native.read(db,keys,undefined,signal);
    signal?.throwIfAborted();
    const baseline=db!==previousDb?activeBooks.map(book=>{
      if(book.nativeProgressRestore!=='armed')return book;
      const next={...book};delete next.nativeProgressSample;return next;
    }):activeBooks;
    const applied=native.apply(baseline,samples,undefined,keys);
    const next=applied===books?books:applied.map((book,i)=>book===books[i]?book:promoteReadingStatus(book,books[i]));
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
async function handleAction(message,signal,receivedAt=performance.now(),sender) {
  await ready;
  switch (message.type) {
    case 'reader-annotations':
    case 'reader-state':
    case 'reader-progress': {
      if(!await scopedReaderAllowed(chrome.storage.local))throw Error('Reader is not enabled for this account');
      if(!Number.isInteger(sender?.tab?.id))throw Error('Reader source changed');
      const tab=await chrome.tabs.get(sender.tab.id);
      const direct=ownReader(sender.url);
      // Only the top-level route for this account and record is trusted.
      const current=ownReader(tab.pendingUrl||tab.url);
      if(!direct||sender.frameId!==0||current?.bookId!==direct.bookId)throw Error('Reader source changed');
      const book=await records.get(direct.bookId);
      if(message.type==='reader-annotations'){
        if(!book?.tracked||recordKind(book)!=='pdf'||message.recordId!==book.id||
           message.createdAt!==(book.firstOpenedAt??0))return {ok:false,error:'unavailable'};
        return annotations.handle(book,message).catch(()=>({ok:false,error:'storage'}));
      }
      if(!book?.tracked||recordKind(book)!=='pdf')return {tracked:false};
      if(message.type==='reader-state'){
        const state=await pdfStorage.snapshot();
        const pending=readerHandoffs.take(book.id,readerRoute.accessId);
        const usePending=pending&&pending.scope===state.scope&&(cloudLocalPdf(book)?state.localEnabled:state.enabled&&state.preference==='cloud');
        const cloud=usePending?pending:await pdfStorage.open(book,{signal:AbortSignal.any([signal,AbortSignal.timeout(3000)])});
        const usableCloud=cloud&&cloud.scope===await pdfStorage.sessionScope();
        const source=usableCloud?{url:cloud.url,kind:'cloud'}:await readerSource(book,chrome);
        const latest=await chrome.tabs.get(tab.id);
        if(ownReader(latest.pendingUrl||latest.url)?.bookId!==direct.bookId||!await directReaderActive())throw Error('Reader source changed');
        await assertActive();
        return {tracked:true,recordId:book.id,createdAt:book.firstOpenedAt??0,page:book.progress?.page,title:book.title,
          downloadUrl:source?.url,sourceKind:source?.kind,
          permissionOrigin:source?null:readerPermissionOrigin(book),
          nativeUrl:readingUrl({...book,url:source?.url??normalizePdfUrl(book.url,{allowSuffixlessOnline:true})})};
      }
      if(message.recordId!==undefined&&message.recordId!==book.id)return {tracked:false};
      const observed=readerProgress(book,message.page,message.operationAt);
      const next=observed===book?book:promoteReadingStatus(observed,book);
      if(next!==book){
        await records.update(next,book);
        invalidateNativeCache();
        cloudLifecycle.mark([book.id]);
      }
      return {tracked:true,recordId:book.id};
    }
    case 'resolve-pdf-reader': {
      const tab=await chrome.tabs.get(message.tabId);
      if(!tab?.active||tab.url!==message.expectedUrl)return {reader:null};
      const route=ownReader(tab.url);
      if(route&&await scopedReaderAllowed(chrome.storage.local)){
        const book=await records.get(route.bookId),latest=await chrome.tabs.get(tab.id);
        return {reader:book?.tracked&&recordKind(book)==='pdf'&&latest.active&&latest.url===tab.url?{bookId:book.id,scope:await pdfStorage.sessionScope()}:null};
      }
      const scope=cloudReaderPath(tab.url)?await pdfStorage.sessionScope():null;
      const candidate=matchTrackedPdfTab(await records.identities(),tab,scope);
      const book=candidate&&await records.get(candidate.id);
      const latest=await chrome.tabs.get(tab.id);
      if(latest.url!==tab.url||!latest.active||scope&&await pdfStorage.sessionScope()!==scope)return {reader:null};
      return {reader:matchTrackedPdfTab(book?[book]:[],latest,scope)?{bookId:book.id,scope}:null};
    }
    case 'refresh-reading-activity': {
      // Return immediately: the page uses the durable local snapshot.
      void scheduleActivitySync();
      return {};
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
      let useReader=recordKind(existing)==='pdf'&&await directReaderActive();
      const reuseOptions={allowNative:browserKind()==='edge'};
      if(await focusOpenRecord(scopedExisting,chrome,assertActive,useReader?readerRoute:undefined,reuseOptions)){timings.reusedTab=true;return finish();}
      const native=useReader?null:getBrowserAdapter().nativeProgress;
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
      // Settings may have changed during a bounded cloud refresh.
      useReader=recordKind(book)==='pdf'&&await directReaderActive();
      // Native progress collection may take time; check again before create.
      const scopedBook=book.cloudReader&&book.cloudReader.scope!==await pdfStorage.sessionScope()?{...book,cloudReader:undefined}:book;
      if(await focusOpenRecord(scopedBook,chrome,assertActive,useReader?readerRoute:undefined,reuseOptions)){timings.reusedTab=true;return finish();}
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
      const armed=useReader?(safeBook.progress?{...safeBook,nativeProgressRestore:'pending'}:safeBook):native?native.prepareHandoff(safeBook,target.url,alias,refreshed.samples,refreshed.sampled,refreshed.sampledKeys):armRestore(aliased,false);
      // Save the destination alias/guard before opening, so a fast native
      // viewer cannot publish an initialization row under the old identity.
      if(armed!==book)await records.update(armed,book);
      try{
        await assertActive();
        if(useReader&&await directReaderActive()){
          if(cloud)readerHandoffs.put(book.id,readerRoute.accessId,cloud);
          await chrome.tabs.create({url:directReaderUrl(readerBase,book.id,readerRoute.accessId)});
        }else{
          // Preserve original URL and page-anchor resume for native navigation.
          await chrome.tabs.create({url:readingUrl(target)});
        }
      }
      catch(error){if(armed!==book)await records.update(book,armed);throw error;}
      return finish();
    }
    case 'enroll-current': {
      const tab = await chrome.tabs.get(message.tabId);
      const input = describeRecordUrl(tab?.url || tab?.pendingUrl);
      if (!input) throw new Error('当前标签页不支持收藏，请打开网页或 PDF。');
      if (message.expectedUrl !== undefined && input.url !== message.expectedUrl) throw new Error('页面已变化，请刷新后重试。');
      const result=await addBook({...input,title:deriveRecordTitle(tab,input)},message.shelfId);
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
      // These two changes share a single storage.local.set commit.
      const name = validateCategoryName(message.name);
      let input,currentTab;
      if (message.url !== undefined) {
        const descriptor = describeRecordUrl(message.url);
        if (!descriptor) throw new Error('链接无效，类别和记录均未创建。');
        if (descriptor.url.startsWith('file:') && !await hasFileSchemeAccess(chrome)) throw new Error('请在浏览器扩展详情中开启「允许访问文件网址」。');
        input = { ...descriptor, title: message.title };
      } else {
        const tab = currentTab=await chrome.tabs.get(message.tabId);
        const descriptor = describeRecordUrl(tab?.url || tab?.pendingUrl);
        if (!descriptor) throw new Error('当前标签页不支持收藏，类别和记录均未创建。');
        if (message.expectedUrl !== undefined && descriptor.url !== message.expectedUrl) throw new Error('页面已变化，请刷新后重试。');
        input = { ...descriptor, title: deriveRecordTitle(tab, descriptor) };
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
  try{return await switchEnrolledPdf({api:chrome,tab,book,route:readerRoute,allowed:directReaderActive,assertActive});}
  catch(error){reportError(error);return false;} // enrollment already committed
}

async function addBook(input,shelfId,category) {
  const {index,shelves=[]}=await records.readIndex(['shelves']);
  if(category)assertCategoryUnique(shelves,category.name);
  const targetShelf=category?.id??(shelves.some(s=>s.id===shelfId)?shelfId:DEFAULT_SHELF);
  // Identity entries contain every field needed for URL matching. Only a
  // duplicate needs the actual record (e.g. to preserve title and progress).
  const {added,book:match,books}=enrollBook(index,input,Date.now(),targetShelf);
  let book;
  if(added)book=stampRecordFields(match);
  else{
    book=await records.get(match.id);
    if(!book?.tracked||book.id!==match.id||book.url!==match.url||recordKind(book)!==recordKind(match))
      throw Error('记录不存在。');
    if(category)book=stampRecordFields({...book,shelfId:category.id},book);
  }
  if(added||category||books.length!==index.length){
    // Unchanged entries retain the same references on both sides of the
    // diff. Commit the one changed book and any new category atomically,
    // preserving replace()'s cleanup of legacy untracked entries.
    const next=added||category?books.map(entry=>entry===match?book:entry):books;
    await records.replace(next,category?{shelves:[...shelves,category]}:{},index);
  }
  return {added,book};
}

listen(chrome.runtime.onInstalled,details => {
  serialWrite(async () => { await ready; await openWelcomeOnInstall(details); }).catch(reportError);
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
  if(!trustedScopedMessage(message,_sender)){sendResponse({ok:false,error:'Account library scope changed'});return false;}
  if(['reader-state','reader-progress','reader-annotations'].includes(message.type)&&!readerPage(_sender.url,readerBase))return false;
  if(message.type==='resolve-pdf-reader'&&(_sender.id!==chrome.runtime.id||_sender.url!==chrome.runtime.getURL('src/popup.html')))return false;
  const receivedAt=performance.now();
  const foreground=enrollmentActions.has(message.type)||message.type==='open-record'||
    message.type==='reader-annotations'&&message.action!=='read';
  serialWrite(signal=>handleAction(message,signal,receivedAt,_sender),{foreground,background:message.type==='refresh-native-progress'})
    .then(async result => {
      await assertActive();
      sendResponse({ ok: true, ...result });
      if(libraryMutations.has(message.type))scheduleLibrarySync().catch(()=>{});
      if (result.book) {
        scheduleCover(result.book).catch(reportError);
        if(recordKind(result.book)==='pdf')serialWrite(async signal=>{
          await refreshNativeProgress(false,signal);
          signal.throwIfAborted();
          if(cloudPdfUrl(result.book)||cloudLocalPdf(result.book))await cloudProgress.sync({bookIds:[result.book.id],signal});
        },{background:true}).catch(()=>{});
      }
    })
    .catch(error => sendResponse({ ok: false, error: error.message || String(error) }));
  return true;
});

listen(chrome.tabs.onUpdated,(_tabId, changes, tab) => {
  if(changes.url){
    invalidateNativeCache();visualProgress?.invalidate();
    if(visualProgress)serialWrite(()=>visualProgress.forget(_tabId),{background:true}).catch(()=>{});
  }
  if (changes.url || changes.status === 'complete') updateKnownTab(tab).catch(reportError);
});
listen(chrome.tabs.onActivated,async ({ tabId }) => {
  visualProgress?.invalidate();
  try { await updateKnownTab(await chrome.tabs.get(tabId)); } catch { /* tab closed */ }
});
// Chromium exposes no native PDF page-change event. Sample after tab close
// and on the existing reading alarm; only changed online pages are queued.
listen(chrome.windows?.onFocusChanged,()=>visualProgress?.invalidate());
listen(chrome.tabs.onRemoved,tabId=>{
  visualProgress?.invalidate();
  if(visualProgress)serialWrite(()=>visualProgress.forget(tabId),{background:true}).catch(()=>{});
  invalidateNativeCache();
  serialWrite(async signal=>{await ready;await refreshNativeProgress(false,signal);},{background:true})
    .then(()=>cloudLifecycle.flush()).catch(()=>{});
});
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
  const books=await records.identities(),direct=ownReader(url);
  const bookId=(direct?books.find(b=>b.id===direct.bookId&&b.tracked):findTrackedRecord(books,url))?.id??null;
  const {readingSample}=await chrome.storage.session.get('readingSample');
  const sample={bookId,tabId,time:now,accessId:services.lease.accessId};
  await chrome.storage.session.set({readingSample:sample});
  const elapsed=readingSampleInterval(readingSample,sample);
  if(elapsed<2)return;
  await serialWrite(async()=>{
    const current=await records.get(bookId);
    if(!current?.tracked)return;
    const sinceReset=current.readingStatusReset?.at;
    const activeElapsed=sinceReset?Math.min(elapsed,Math.max(0,(now-sinceReset)/1000)):elapsed;
    const patch=services.lease.owner==='guest'?{}:await prepareReadingTick(services.storage,now,elapsed);
    const book=activeElapsed>=2?{...current,readSeconds:(current.readSeconds||0)+Math.round(activeElapsed)}:current;
    const next=stampRecordFields(promoteReadingStatus(book,current,now),current,now);
    await records.update(next,current,patch);
  });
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
    readingTick().catch(reportError).then(()=>serialWrite(async signal=>{await ready;await refreshNativeProgress(false,signal);if(!await directReaderActive())await visualProgress?.sample(signal);},{background:true})).catch(reportError);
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
