import {createInstalledUpdateCheck} from './installed-update.mjs';
import {createPdfStorage} from './cloud-pdf-storage.mjs';
import {createCloudLibrary} from './cloud-library.mjs';
import {createCloudProgress,cloudPdfUrl} from './cloud-progress.mjs';
import {createCloudStatus} from './cloud-status.mjs';
import {changedOnlineIds,createCloudLifecycle} from './cloud-lifecycle.mjs';
import {installAccountBackground} from './account-background.mjs';
import {ACCOUNT_KEY} from './account-client.mjs';
import {focusOpenRecord} from './open-record.mjs';
import {getBrowserAdapter} from './browser/index.mjs';
import {markImportedProgress,armRestore,readingUrl,relinkLocalPdf} from './native-progress.mjs';
import { openWelcomeOnInstall } from './welcome.mjs';
import { validateCategoryName, assertCategoryUnique, renameCategory, deleteCategory } from './category-management.mjs';
import { updateReadingStatus } from './reading-status.mjs';
/* Orna: opt-in reading metadata, native PDF page capture and approximate
   foreground time. Never intercept PDF rendering or auto-enroll new URLs. */
import {
  normalizePdfUrl, cloudReaderPath, describeRecordUrl, deriveRecordTitle, findTrackedRecord, recordKind, enrollBook, touchTrackedBook, addReadingSeconds, renameRecord
} from './core.mjs';
import { createBackup, mergeBackup } from './backup.mjs';
import { COVER_RENDERER_VERSION, shouldRecoverCover } from './cover-state.mjs';

const DEFAULT_SHELF = 'reading';
const ALARM_NAME = 'reading-tick';
const checkInstalledUpdate=createInstalledUpdateCheck(chrome);
const CLOUD_ALARM='orna-cloud-progress';
const cloudLibrary=createCloudLibrary(chrome.storage.local);
const pdfStorage=createPdfStorage(chrome);
const cloudProgress=createCloudStatus(chrome,createCloudProgress(chrome,fetch,{library:cloudLibrary,pdfStorage}));
const cloudLifecycle=createCloudLifecycle(bookIds=>serialWrite(async()=>{
  await ready;
  return cloudProgress.sync({bookIds});
}));
async function syncCloudFallback(){
  await cloudLifecycle.flush();
  return serialWrite(async()=>{await ready;return cloudProgress.sync({all:true});});
}
const coverJobs = new Map();
let offscreenOpening = null;
let coverQueue = Promise.resolve();

// Only render covers for the user's explicitly saved records. The offscreen
// renderer runs independently of the extension popup's short lifetime.
async function mayReadCoverSource(url) {
  if (url.startsWith('file:')) return chrome.extension.isAllowedFileSchemeAccess();
  const parsed = new URL(url);
  return chrome.permissions.contains({ origins: [parsed.protocol + '//' + parsed.hostname + '/*'] });
}

async function openCoverRenderer() {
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

async function setCoverStatus(bookId, status) {
  return serialWrite(async () => {
    const { books = [], coverStatuses = {} } = await chrome.storage.local.get(['books', 'coverStatuses']);
    if (!books.some(book => book.id === bookId && book.tracked)) return false;
    const next = { ...status, rendererVersion: COVER_RENDERER_VERSION };
    if (JSON.stringify(coverStatuses[bookId]) === JSON.stringify(next)) return true;
    await chrome.storage.local.set({ coverStatuses: { ...coverStatuses, [bookId]: next } });
    return true;
  });
}

async function renderInOffscreen(book) {
  // createDocument() may resolve just before the document's module registers
  // its message listener. Retry that startup race without retrying real PDF
  // parsing/permission errors.
  let lastError;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const response = await chrome.runtime.sendMessage({
        namespace: 'weblibrary-offscreen',
        type: 'render-cover',
        book
      });
      if (!response) throw new Error('封面渲染进程尚未就绪');
      if (!response.ok) throw new Error(response.error || '第一页封面渲染失败');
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
  if (!book?.tracked||!book.url) return Promise.resolve();
  const web = recordKind(book) === 'web';
  if (coverJobs.has(book.id)) return coverJobs.get(book.id);
  const job = coverQueue.catch(() => {}).then(async () => {
    // Removed records must not be downloaded or rendered.
    const { books = [], coverStatuses = {} } = await chrome.storage.local.get(['books', 'coverStatuses']);
    if (!books.some(saved => saved.id === book.id && saved.tracked === true)) return;
    if (!force && ['ready', ...(web ? ['web-fallback'] : [])].includes(coverStatuses[book.id]?.state)) return;
    try {
      if (!await mayReadCoverSource(book.url)) {
        await setCoverStatus(book.id, { state: 'permission-required' });
        return;
      }
      if (!await setCoverStatus(book.id, { state: 'rendering' })) return;
      await openCoverRenderer();
      let timer, result;
      try {
        result = await Promise.race([
          renderInOffscreen(book),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('封面生成超时')), 45000);
          })
        ]);
      } catch (error) {
        if (error.message === '封面生成超时') {
          await chrome.offscreen.closeDocument().catch(() => {});
        }
        throw error;
      } finally { clearTimeout(timer); }
      const retained = await setCoverStatus(book.id, { state: web && !result.rich ? 'web-fallback' : 'ready' });
      // A removal during rendering must not resurrect a cached webpage cover.
      if (!retained && web && result.rich) {
        await chrome.runtime.sendMessage({namespace:'weblibrary-offscreen', type:'remove-cover', bookId:book.id});
      }
    } catch (error) {
      await setCoverStatus(book.id, {
        state: web ? 'web-fallback' : 'error',
        error: error?.message || '封面生成失败',
        at: Date.now()
      });
    }
  }).finally(() => coverJobs.delete(book.id));
  coverJobs.set(book.id, job);
  coverQueue = job.catch(() => {});
  return job;
}

// Cloud-restored records need locally generated covers, just like enrollments.
chrome.storage.onChanged?.addListener((changes,area)=>{
  if(area!=='local')return;
  if(changes[ACCOUNT_KEY])serialWrite(async()=>{
    const {books=[]}=await chrome.storage.local.get('books');
    const scope=await pdfStorage.sessionScope();
    const next=books.map(b=>{if(!b.cloudReader||b.cloudReader.scope===scope)return b;const out={...b};delete out.cloudReader;delete out.nativeReaderKey;if(out.progress){out.nativeProgressRestore='pending';delete out.nativeProgressSample;}return out;});
    if(next.some((b,i)=>b!==books[i]))await chrome.storage.local.set({books:next});
  }).catch(()=>{});
  if(!changes.books)return;
  const old=new Map((changes.books.oldValue||[]).map(b=>[b.id,b.url]));
  for(const book of changes.books.newValue||[]){
    if(book.tracked&&book.url&&old.get(book.id)!==book.url)scheduleCover(book).catch(console.error);
  }
});
chrome.permissions.onAdded.addListener(() => {
  // When the user explicitly enables optional website access, retry
  // previously enrolled records without depending on the popup remaining open.
  chrome.storage.local.get('books').then(({ books = [] }) => {
    for (const book of books) {
      if (!book.tracked) continue;
      // Permission can arrive while the original job is marking itself denied.
      const existing = coverJobs.get(book.id);
      Promise.resolve(existing).catch(() => {}).then(() => scheduleCover(book)).catch(console.error);
    }
  }).catch(console.error);
});

let queue = Promise.resolve();
function serialWrite(fn) {
  const result = queue.then(fn);
  // The caller handles and reports failures; preserve the queue after rejection.
  queue = result.catch(() => {});
  return result;
}

async function init() {
  const existing = await chrome.storage.local.get(['books', 'shelves']);
  const updates = {};
  if (!Array.isArray(existing.books)) {
    updates.books = [];
  } else if (existing.books.some(b => b.tracked !== true)) {
    // Legacy prototype automatically collected books without an explicit opt-in.
    // Discard those records rather than silently treating them as user-enrolled.
    updates.books = existing.books.filter(b => b.tracked === true);
  }
  if (!Array.isArray(existing.shelves) || !existing.shelves.length) {
    updates.shelves = [{ id: DEFAULT_SHELF, name: '未分类' }];
  } else if (!existing.shelves.some(s => s.id === DEFAULT_SHELF)) {
    updates.shelves = [{ id: DEFAULT_SHELF, name: '未分类' }, ...existing.shelves];
  } else if (existing.shelves.some(s => s.id === DEFAULT_SHELF && s.name === 'Reading')) {
    updates.shelves = existing.shelves.map(s => s.id === DEFAULT_SHELF && s.name === 'Reading' ? { ...s, name: '未分类' } : s);
  }
  if (Object.keys(updates).length) await chrome.storage.local.set(updates);
  await chrome.alarms.create(ALARM_NAME, { periodInMinutes: 0.5 });
  if(!await chrome.alarms.get?.(CLOUD_ALARM))await chrome.alarms.create(CLOUD_ALARM, { periodInMinutes: 2 });
}
const ready = init().catch(error => {
  console.error('Orna initialization failed:', error);
  throw error;
});

// Reconcile old renderer failures and jobs interrupted by an extension reload.
ready.then(async () => {
  const { books = [], coverStatuses = {} } = await chrome.storage.local.get(['books', 'coverStatuses']);
  for (const book of books) {
    if (book.tracked && (recordKind(book) === 'web' ? !['ready','web-fallback'].includes(coverStatuses[book.id]?.state) : shouldRecoverCover(coverStatuses[book.id]))) {
      scheduleCover(book).catch(console.error);
    }
  }
}).catch(console.error);

async function updateKnownTab(tab) {
  const url = tab?.url || tab?.pendingUrl;
  if (!describeRecordUrl(url)&&!cloudReaderPath(url)) return;
  await serialWrite(async () => {
    await ready;
    const { books = [] } = await chrome.storage.local.get('books');
    const next = touchTrackedBook(books, url, Date.now());
    if (next !== books) await chrome.storage.local.set({ books: next });
  });
}

// All capture and restore writes share the existing serialized queue.
// Profile discovery is automatic and local; failure never changes a page.
async function refreshNativeProgress(includeSamples=false) {
  const native=getBrowserAdapter().nativeProgress;
  if(!native)return {sampled:false,updated:0};
  const {books=[],nativeProgressDb:previousDb}=await chrome.storage.local.get(['books','nativeProgressDb']);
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
    db=await native.discover(books);
    if(!db)return {sampled:false,updated:0};
    const samples=await native.read(db,keys);
    const baseline=db!==previousDb?activeBooks.map(book=>{
      if(book.nativeProgressRestore!=='armed')return book;
      const next={...book};delete next.nativeProgressSample;return next;
    }):activeBooks;
    const next=native.apply(baseline,samples);
    if(next!==books){
      await chrome.storage.local.set({books:next});
      cloudLifecycle.mark(changedOnlineIds(books,next));
    }
    return {sampled:true,updated:next.filter((b,i)=>b.progress!==books[i].progress).length,...(includeSamples?{samples,sampledKeys:keys}: {})};
  }catch(error){
    return {sampled:false,updated:0,...(db?{warning:error.message}: {})};
  }
}
function nativeKeyForCloudReader(url){
  const native=getBrowserAdapter().nativeProgress;
  return native?{nativeKey:native.recordKey(url)}:{};
}
async function handleAction(message) {
  await ready;
  switch (message.type) {
    case 'refresh-native-progress': {
      const native=await refreshNativeProgress();
      // Listing records must reconcile remote pages even if the local Edge
      // database is inaccessible or none of the PDF tabs are open.
      try{const result=await cloudProgress.sync({all:true,signal:AbortSignal.timeout(15000)});if(result.state==='disabled')return refreshNativeProgress();}
      catch{/* Local records remain usable offline; the cloud monitor reports failure. */}
      return native;
    }
    case 'open-record': {
      const {books:initial=[]}=await chrome.storage.local.get('books');
      const existing=initial.find(b=>b.id===message.bookId&&b.tracked);
      if(!existing)throw Error('记录不存在。');
      if(!existing.url)throw Error('请先重新关联本地 PDF。');
      // A live reader is authoritative: do not reload, jump to a stored
      // page or arm a restore merely because the user switches back to it.
      const scopedExisting=existing.cloudReader&&existing.cloudReader.scope!==await pdfStorage.sessionScope()?{...existing,cloudReader:undefined}:existing;
      if(await focusOpenRecord(scopedExisting))return {opened:true};
      let refreshed=recordKind(existing)==='pdf'?await refreshNativeProgress(true):{sampled:false};
      if(cloudPdfUrl(existing)){
        // Resolve this document immediately, not whichever batch the
        // periodic cursor happens to select. Cloud failure is non-fatal.
        try{await cloudProgress.sync({bookIds:[existing.id],signal:AbortSignal.timeout(5000)});}
        catch{/* Continue using the last locally saved page. */}
        // A cloud restore discards the old native sample; establish the
        // destination baseline again before arming the reader.
        const {books:current=[]}=await chrome.storage.local.get('books');
        const restored=current.find(b=>b.id===existing.id);
        if(restored?.nativeProgressRestore==='pending'&&restored.nativeProgressSample===undefined)
          refreshed=await refreshNativeProgress(true);
      }
      const {books=[]}=await chrome.storage.local.get('books');
      const book=books.find(b=>b.id===message.bookId&&b.tracked);
      if(!book)throw Error('记录不存在。');
      // Native progress collection may take time; check again before create.
      const scopedBook=book.cloudReader&&book.cloudReader.scope!==await pdfStorage.sessionScope()?{...book,cloudReader:undefined}:book;
      if(await focusOpenRecord(scopedBook))return {opened:true};
      const cloud=await pdfStorage.open(book);
      const target=cloud?{...book,url:cloud.url}:book;
      const native=getBrowserAdapter().nativeProgress;
      const alias=cloud?{path:cloudReaderPath(cloud.url),...nativeKeyForCloudReader(cloud.url),scope:cloud.scope}:null;
      const aliased=alias?{...book,cloudReader:alias}:book;
      const armed=native?native.prepareHandoff(book,target.url,alias,refreshed.samples,refreshed.sampled,refreshed.sampledKeys):armRestore(aliased,false);
      // Save the destination alias/guard before opening, so a fast native
      // viewer cannot publish an initialization row under the old identity.
      if(armed!==book)await chrome.storage.local.set({books:books.map(b=>b.id===book.id?armed:b)});
      try{await chrome.tabs.create({url:readingUrl(target)});}
      catch(error){if(armed!==book)await chrome.storage.local.set({books});throw error;}
      return {opened:true};
    }
    case 'relink-local-pdf': {
      if(!await chrome.extension.isAllowedFileSchemeAccess())throw Error('请在浏览器扩展详情中开启「允许访问文件网址」。');
      const {books=[]}=await chrome.storage.local.get('books');
      const next=relinkLocalPdf(books,message.bookId,message.path);
      if(next!==books)await chrome.storage.local.set({books:next});
      return {updated:true,book:next.find(b=>b.id===message.bookId)};
    }
    case 'export-backup': {
      const progress=await refreshNativeProgress();
      const existing = await chrome.storage.local.get(['books', 'shelves']);
      return { backup: createBackup(existing), ...(progress.warning?{warning:progress.warning}:{}) };
    }
    case 'import-backup': {
      // Validate entire file and build a merge before touching persistent data.
      const existing = await chrome.storage.local.get(['books', 'shelves']);
      const merged = mergeBackup(existing, message.backup);
      await chrome.storage.local.set({ books: markImportedProgress(existing.books||[],merged.books), shelves: merged.shelves });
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
      if (input.url.startsWith('file:') && !await chrome.extension.isAllowedFileSchemeAccess()) throw new Error('请在浏览器扩展详情中开启「允许访问文件网址」。');
      return addBook({ ...input, title: message.title }, message.shelfId);
    }
    case 'enroll-online': {
      const url = normalizePdfUrl(message.url);
      if (!url || !/^https?:\/\//i.test(url)) throw new Error('请输入有效的 http(s) PDF 链接。');
      return addBook({ url, title: message.title }, message.shelfId);
    }
    case 'remove-book': {
      const { books = [], coverStatuses = {} } = await chrome.storage.local.get(['books', 'coverStatuses']);
      const deletion=await cloudLibrary.deletionPatch({books:books.filter(b=>b.id===message.bookId)});
      const nextStatuses = { ...coverStatuses };
      delete nextStatuses[message.bookId];
      await chrome.storage.local.set({
        books: books.filter(b => b.id !== message.bookId),
        coverStatuses: nextStatuses,...deletion
      });
      return { removed: true };
    }
    case 'generate-cover':
    case 'recover-cover': {
      const { books = [], coverStatuses = {} } = await chrome.storage.local.get(['books', 'coverStatuses']);
      const book = books.find(item => item.id === message.bookId && item.tracked === true);
      if (!book) throw new Error('记录不存在。');
      if (message.type === 'recover-cover' && (recordKind(book) === 'web' ? coverStatuses[book.id]?.state !== 'ready' : !shouldRecoverCover(coverStatuses[book.id], { missing: true }))) {
        return { queued: false };
      }
      scheduleCover(book, { force: true }).catch(console.error);
      return { queued: true };
    }
    case 'rename-record': {
      const {books=[]} = await chrome.storage.local.get('books');
      const next = renameRecord(books,message.bookId,message.title);
      if (next !== books) await chrome.storage.local.set({books:next});
      return {updated:true};
    }
    case 'set-reading-status': {
      const { books = [] } = await chrome.storage.local.get('books');
      const next = updateReadingStatus(books, message.bookId, message.status, Date.now());
      if (next !== books) await chrome.storage.local.set({ books: next });
      return { updated: true };
    }
    case 'move-book': {
      const { books = [], shelves = [] } = await chrome.storage.local.get(['books', 'shelves']);
      if (!shelves.some(s => s.id === message.shelfId)) throw new Error('类别不存在。');
      if (!books.some(b => b.id === message.bookId)) throw new Error('书籍不存在。');
      await chrome.storage.local.set({ books: books.map(b => b.id === message.bookId ? { ...b, shelfId: message.shelfId } : b) });
      return { moved: true };
    }
    case 'rename-category': {
      const { shelves = [] } = await chrome.storage.local.get('shelves');
      const next = renameCategory(shelves, message.shelfId, message.name);
      if (next !== shelves) await chrome.storage.local.set({ shelves: next });
      return { renamed: true };
    }
    case 'delete-category': {
      const { shelves = [], books = [] } = await chrome.storage.local.get(['shelves', 'books']);
      const next = deleteCategory(shelves, books, message.shelfId);
      const deletion=await cloudLibrary.deletionPatch({shelves:shelves.filter(s=>s.id===message.shelfId)});
      await chrome.storage.local.set({ shelves: next.shelves, books: next.books,...deletion });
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
        if (descriptor.url.startsWith('file:') && !await chrome.extension.isAllowedFileSchemeAccess()) throw new Error('请在浏览器扩展详情中开启「允许访问文件网址」。');
        input = { ...descriptor, title: message.title };
      } else {
        const tab = await chrome.tabs.get(message.tabId);
        const descriptor = describeRecordUrl(tab?.url || tab?.pendingUrl);
        if (!descriptor) throw new Error('当前标签页不支持收藏，类别和记录均未创建。');
        if (message.expectedUrl !== undefined && descriptor.url !== message.expectedUrl) throw new Error('页面已变化，请刷新后重试。');
        input = { ...descriptor, title: deriveRecordTitle(tab, descriptor) };
      }
      const { shelves = [], books = [] } = await chrome.storage.local.get(['shelves', 'books']);
      assertCategoryUnique(shelves, name);
      const category = { id: crypto.randomUUID(), name };
      const result = enrollBook(books, input, Date.now(), category.id);
      // Reorganizing a previously enrolled PDF must still put it into
      // the new category without inserting a duplicate record.
      const nextBooks = result.added ? result.books
        : result.books.map(book => book.id === result.book.id
          ? { ...book, shelfId: category.id }
          : book);
      await chrome.storage.local.set({ shelves: [...shelves, category], books: nextBooks });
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
  const { books = [], shelves = [] } = await chrome.storage.local.get(['books', 'shelves']);
  const targetShelf = shelves.some(s => s.id === shelfId) ? shelfId : DEFAULT_SHELF;
  const result = enrollBook(books, input, Date.now(), targetShelf);
  if (result.added || result.books.length !== books.length) {
    await chrome.storage.local.set({ books: result.books });
  }
  return { added: result.added, book: result.book };
}

chrome.runtime.onInstalled.addListener(details => {
  serialWrite(async () => { await ready; await openWelcomeOnInstall(details); }).catch(console.error);
  if(details.reason==='install'||details.reason==='update')syncCloudFallback().catch(()=>{});
});

const libraryMutations=new Set(['enroll-current','enroll-link','enroll-online','create-category-and-enroll','create-category','rename-category','delete-category','rename-record','set-reading-status','move-book','remove-book','import-backup','relink-local-pdf']);
let libraryTimer=null;
async function scheduleLibrarySync(){
  if(!(await chrome.storage.local.get(ACCOUNT_KEY))[ACCOUNT_KEY])return;
  if(libraryTimer!==null)clearTimeout(libraryTimer);
  libraryTimer=setTimeout(()=>{libraryTimer=null;syncCloudFallback().catch(()=>{});},500);
}
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.namespace !== 'weblibrary') return false;
  serialWrite(() => handleAction(message))
    .then(result => {
      sendResponse({ ok: true, ...result });
      if(libraryMutations.has(message.type))scheduleLibrarySync().catch(()=>{});
      if (result.book) {
        scheduleCover(result.book).catch(console.error);
        if(recordKind(result.book)==='pdf')serialWrite(async()=>{
          await refreshNativeProgress();
          if(cloudPdfUrl(result.book))await cloudProgress.sync({bookIds:[result.book.id]});
        }).catch(()=>{});
      }
      if (message.type === 'import-backup') {
        chrome.storage.local.get('books').then(({books = []}) => {
          for (const book of books) if (recordKind(book) === 'web') scheduleCover(book).catch(console.error);
        }).catch(console.error);
      }
    })
    .catch(error => sendResponse({ ok: false, error: error.message || String(error) }));
  return true;
});

chrome.tabs.onUpdated.addListener((_tabId, changes, tab) => {
  if (changes.url || changes.status === 'complete') updateKnownTab(tab).catch(console.error);
});
chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try { await updateKnownTab(await chrome.tabs.get(tabId)); } catch { /* tab closed */ }
});
// Chromium exposes no native PDF page-change event. Sample after tab close
// and on the existing reading alarm; only changed online pages are queued.
chrome.tabs.onRemoved?.addListener(()=>{
  serialWrite(async()=>{await ready;await refreshNativeProgress();})
    .then(()=>cloudLifecycle.flush()).catch(()=>{});
});
chrome.runtime.onStartup?.addListener(()=>{syncCloudFallback().catch(()=>{});});
// Best effort when the worker is alive; the alarm retries if it was suspended.
globalThis.addEventListener?.('online',()=>{syncCloudFallback().catch(()=>{});});

async function readingTick() {
  await ready;
  const now = Date.now();
  const focusedWindow = await chrome.windows.getLastFocused();
  let url = null;
  if (focusedWindow?.focused && await chrome.idle.queryState(60) === 'active') {
    const [tab] = await chrome.tabs.query({ active: true, windowId: focusedWindow.id });
    url = tab?.url;
  }
  const { books = [] } = await chrome.storage.local.get('books');
  url = findTrackedRecord(books, url)?.url ?? null;

  const { readingSample } = await chrome.storage.session.get('readingSample');
  await chrome.storage.session.set({ readingSample: { url, time: now } });
  if (!url || !readingSample || readingSample.url !== url) return;
  const elapsed = Math.min(35, Math.max(0, (now - readingSample.time) / 1000));
  if (elapsed < 2) return;
  await serialWrite(async () => {
    const { books: latest = [] } = await chrome.storage.local.get('books');
    const next = addReadingSeconds(latest, url, elapsed);
    if (next !== latest) await chrome.storage.local.set({ books: next });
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
      else manualCloudSync=serialWrite(async()=>{
        await ready;
        try{return await cloudProgress.sync({all:true,signal:AbortSignal.timeout(15000)});}
        catch{return cloudProgress.snapshot();}
      }).finally(()=>{manualCloudSync=null;});
    }
    result=result||manualCloudSync;
  }else{
    result=serialWrite(async()=>{await ready;return cloudProgress[message.type]();});
  }
  result.then(value=>reply({ok:true,...value}),()=>reply({ok:false}));
  return true;
});
chrome.alarms.onAlarm.addListener(alarm => {
  if(alarm.name===CLOUD_ALARM)syncCloudFallback().catch(()=>{});

  if (alarm.name === ALARM_NAME) {
    readingTick().catch(console.error).then(()=>serialWrite(async()=>{await ready;try{await refreshNativeProgress();}finally{await checkInstalledUpdate();}})).catch(console.error);
  }
});

installAccountBackground(chrome,()=>syncCloudFallback().catch(()=>{}));
