import {createPageLibrary,createViewRefresh} from './page-library.mjs';
import {installCrxUpdateUI} from './crx-update-ui.mjs';
import {hasFileSchemeAccess} from './browser/identity.mjs';
import {coalesceRefresh,mountPopupRecords} from './popup-records.mjs';
import {createLibrarySnapshotReader,createRecordStore,recordChanges} from './record-store.mjs';
import {cloudStoredLocal} from './core.mjs';
import {createPdfCloudIcon,readPdfStorageStatuses,retryPdfStorage,pdfStorageUiChanged,recordListDataChanged,updatePdfCloudIcons} from './pdf-storage-ui.mjs';
import {PDF_STORAGE_KEY} from './cloud-pdf-storage.mjs';
let pdfStorageStatuses={};
import {initTheme} from './theme.mjs';
import {createAddQuotaFeedback,installPopupAddFeedback} from './add-quota-feedback.mjs';
import {installLibraryConsent} from './cloud-consent-ui.mjs';
import {installAccountEntry} from './account-entry.mjs';
import { initLocale, t, getLocale, translateError, categoryDisplayName } from './i18n.mjs';
import { installCoverAuthorization } from './cover-authorization.mjs';
import { installAbout, installSettings } from './about.mjs';
import { createEditableTitle } from './rename-ui.mjs';
import { filterReadingRecords } from './reading-status.mjs';
import {createRecordReadActions} from './record-actions.mjs';
import {pdfPageLabel} from './record-presentation.mjs';
import { renderReadingViews, createReadingStatusMenu, installReadingMenuDismiss, createMenuSafeRender } from './reading-status-ui.mjs';
import { renderWebFallback } from './web-covers.mjs';
import {cloudReaderKey} from './reader/route.mjs';
import {describeCurrentTab} from './reader/mime.mjs';
import { deriveRecordTitle, findTrackedRecord, recordKind, recordLabel } from './core.mjs';
const isReaderTab=url=>Boolean(cloudReaderKey(url));
import { createOptionPicker } from './categories.mjs';
import { addNeedsRefresh, readAddTarget, resolveAddTarget, buildAddAction, NEW_CATEGORY } from './popup-add.mjs';
import { coverObjectUrl } from './covers.mjs';
import { shouldRecoverCover, missingCoverPageCount, cloudCoverPresentation } from './cover-state.mjs';

const $ = selector => document.querySelector(selector);
const [pageLibrary, theme, language] = await Promise.all([createPageLibrary(), initTheme(), initLocale()]);
const libraryApi=pageLibrary.api;
const retryScopedPdfStorage=id=>retryPdfStorage(id,libraryApi);
installAccountEntry();
installSettings(document, language, pageLibrary.send, {storageEvents:libraryApi.storage.onChanged,theme});
installAbout(document, chrome.runtime.getManifest());
installCrxUpdateUI();
installLibraryConsent(document,libraryApi);
installCoverAuthorization();
installReadingMenuDismiss(document);
const categoryOptions = shelves => [...(shelves.length ? shelves : [{id:'reading',name:'未分类'}]).map(c=>({...c,name:categoryDisplayName(c)})),{id:NEW_CATEGORY,name:t('＋ 新建类别')}];
const picker = createOptionPicker($('#add-category-picker'), {
  options: categoryOptions([]),
  onSelect() { renderAdd(); if (picker.value === NEW_CATEGORY) $('#new-category-name').focus(); }
});
const categoryTrigger = $('#add-category-picker .category-trigger');
categoryTrigger.prepend($('#category-label'));
categoryTrigger.querySelector(':scope > span:nth-child(2)').id = 'popup-category-value';
categoryTrigger.setAttribute('aria-labelledby','category-label popup-category-value');
let activeTab, currentTarget, pendingChanges;
let mode = 'current';
let fileAllowed = false;
let busy = false;
let loadVersion = 0;
let previewVersion = 0;
let previewUrl;
let existingIdentity,addQuotaBook=null,addQuotaReason=null;
const popupFeedback=installPopupAddFeedback(document);
const addQuota=createAddQuotaFeedback(libraryApi,{
  isActive:()=>!$('#view-add').hidden,
  onChange:(id,reason)=>{if(id!==addQuotaBook)return;addQuotaReason=reason;renderAdd();}
});
function clearAddFeedback(){addQuota.clear();addQuotaBook=addQuotaReason=null;popupFeedback.clear();}

function targetDescriptor() {
  return mode==='current'?currentTarget:resolveAddTarget({mode,url:$('#online-url').value});
}
function renderAdd() {
  const current = mode === 'current';
  const target = targetDescriptor();
  const alias=current&&isReaderTab(activeTab?.url);
  const existing = current ? currentBook : linkBook;
  const display = existing || target;
  const creating = picker.value === NEW_CATEGORY;
  const fileBlocked = Boolean(target?.url.startsWith('file:') && !fileAllowed);
  $('#current-file').hidden = !current;
  $('#link-fields').hidden = current;
  $('#online-url').disabled = current || busy;
  $('#online-url').required = !current;
  $('#new-category-name').hidden = !creating;
  $('#new-category-name').disabled = !creating || busy;
  $('#new-category-name').required = creating;
  $('#file-hint').hidden = !current || !fileBlocked;
  $('#add-mode-toggle').textContent = current ? t('添加其他链接') : t('返回当前页面');
  $('#add-mode-toggle').classList.toggle('is-return',!current);
  $('#add-mode-toggle').disabled = busy;
  $('#add-category-picker .category-trigger').disabled = busy;
  const button = $('#add-current');
  button.classList.toggle('is-saved',Boolean(existing && !creating));
  button.disabled = busy || $('#view-add').ariaBusy === 'true' || Boolean(alias) || fileBlocked || (!target && !(current && creating)) ||
    (creating && !$('#new-category-name').value.trim()) || Boolean(existing && !creating);
  button.textContent = busy ? t('正在添加…') : existing && !creating ? t('已添加') :
    creating && !target ? t('新建类别') : current ? t('添加当前记录') : t('添加链接');
  if(existing?.id===addQuotaBook&&!creating&&addQuotaReason){
    popupFeedback.render(addQuotaReason);
    message('');
    button.disabled=true;
  }else if(button.classList.contains('is-local-only')||addQuotaBook&&addQuotaReason===null){
    popupFeedback.clear();
  }
  const title = existing?.title || (target ? deriveRecordTitle(activeTab,target) : t('当前页面不支持收藏'));
  $('#current-title').textContent = title;
  $('#current-title').title = title;
  $('#current-source').textContent = display
    ? (display.url?.startsWith('file:') || display.type==='local' ? t('本地文件') : new URL(display.url||activeTab.url).hostname)
    : t('可添加其他链接');
  const kind = $('#current-kind');
  kind.hidden = !display;
  kind.textContent = display ? t(recordLabel({...display,type:display.type==='local'||display.url?.startsWith('file:')?'local':'online'})) : '';
  // Do not fetch a page merely to preview it: use the local design and any cached cover.
  const cover = $('.current-file-icon');
  const version = ++previewVersion;
  if (previewUrl) { URL.revokeObjectURL(previewUrl); previewUrl = undefined; }
  cover.textContent = display ? recordKind(display) === 'pdf' ? 'PDF' : 'WEB' : '—';
  if (display && recordKind(display) === 'web') renderWebFallback({...display,title},cover);
  if (existing && current && !$('#view-add').hidden) coverObjectUrl(existing,{cache:pageLibrary.cache,cacheIdentity:pageLibrary.cacheIdentity(existing.id)}).then(url=>{
    if (!url) return;
    if (version !== previewVersion || mode !== 'current' || $('#view-add').hidden) { URL.revokeObjectURL(url); return; }
    previewUrl = url;
    const image = document.createElement('img');
    image.alt = '';
    image.src = url;
    cover.replaceChildren(image);
  }).catch(console.warn);
}
let records = [];
let readingView = 'all';
let coverStatuses = {},cloudMode;
const coverUrls = new Map();
const mountedBooks = new WeakMap();
let disposeRows;
const coverAttempts = new Set();
function date(time) { return new Date(time).toLocaleDateString(getLocale()); }
function message(value) { $('#add-status').textContent = value; }
async function command(type, params = {}) {
  const response = await pageLibrary.send({ namespace: 'weblibrary', type, ...params });
  if (!response?.ok) throw new Error(response?.error || t('操作失败'));
  return response;
}
async function openLibrary() {
  const url=chrome.runtime.getURL('src/library.html');
  const tabs=await chrome.tabs.query({currentWindow:true});
  const existing=tabs.find(tab=>tab.url?.split('#')[0]===url);
  // Return to the shelf landing page even if the open tab is in Settings or My Records.
  if(existing)await chrome.tabs.update(existing.id,{active:true,url});
  else await chrome.runtime.openOptionsPage();
  window.close();
}
$('#expand').addEventListener('click', () => openLibrary());
$('#open-all').addEventListener('click', () => openLibrary());
document.querySelectorAll('.top-tab').forEach(button => button.addEventListener('click', () => {
  const view = button.dataset.view;
  if (button.getAttribute('aria-selected') === 'true') return;
  document.querySelectorAll('.top-tab').forEach(tab => {
    const selected = tab.dataset.view === view;
    tab.classList.toggle('active', selected);
    tab.setAttribute('aria-selected', String(selected));
  });
  $('#view-add').hidden = view !== 'add';
  $('#view-records').hidden = view !== 'records';
  if (view === 'records') {
    clearAddFeedback();
    ++linkVersion;
    linkBook = undefined;
    message('');
  } else {
    disposeRows?.();
    disposeRows = undefined;
    recordsLoaded = false;
    snapshots = createLibrarySnapshotReader(store);
    records = [];
    coverStatuses = {};
    pdfStorageStatuses = {};
    $('#reading-views').replaceChildren();
    $('#record-count').textContent = '';
    $('#recent-records').replaceChildren();
    $('#reading-status-error').hidden = true;
    $('#view-add').ariaBusy = 'true';
    $('#add-current').disabled = true;
  }
  load().catch(reportLoadError);
}));

const store = createRecordStore(libraryApi.storage.local);
let snapshots = createLibrarySnapshotReader(store);
let currentBook, linkBook, linkVersion = 0, addShelves = [], recordsLoaded = false, refreshedProgress = false;

// A pasted URL can change again before its lookup completes. Keep Enter
// responsive: the transaction always checks the submitted address itself.
function refreshLink() {
  const version = ++linkVersion;
  const target = mode === 'link' && targetDescriptor();
  linkBook = undefined;
  renderAdd();
  if (!target) return;
  store.findTracked(target.url).then(book=>{
    if (version !== linkVersion || busy) return;
    linkBook = book;
    renderAdd();
  }).catch(error=>{if (version === linkVersion) reportLoadError(error);});
}

async function loadAdd(version) {
  const [[tab], allowed] = await Promise.all([
    chrome.tabs.query({active:true,currentWindow:true}), hasFileSchemeAccess(chrome)
  ]);
  if (version !== loadVersion) return;
  const reader = isReaderTab(tab?.url);
  let bookId;
  if (reader) {
    try { bookId = (await command('resolve-pdf-reader', {tabId:tab.id,expectedUrl:tab.url})).reader?.bookId; }
    catch { /* Unresolved Reader pages must not be offered for enrollment. */ }
  }
  const [{shelves,existing},target] = await Promise.all([
    readAddTarget(store, {url:tab?.url,reader,bookId}),
    tab?.url && describeCurrentTab(chrome,tab,libraryApi.storage.local.accessId)
  ]);
  await pageLibrary.assertActive();
  if (version !== loadVersion) return;
  activeTab = tab;
  currentTarget = target;
  fileAllowed = allowed;
  addShelves = shelves;
  currentBook = existing;
  picker.refresh(categoryOptions(shelves));
  if (mode === 'current' && existing && existingIdentity !== existing.id && !busy) picker.select(existing.shelfId);
  existingIdentity = existing?.id;
  $('#view-add').ariaBusy = 'false';
  if (mode === 'link') refreshLink();
  else renderAdd();
}

async function loadRecords(version) {
  if (!refreshedProgress) {
    refreshedProgress = true;
    command('refresh-cloud-progress').catch(()=>{});
  }
  const [data, statuses] = await Promise.all([
    snapshots.read(['coverStatuses','ornaCloudProgressV1'], {full:!recordsLoaded}),
    readPdfStorageStatuses(libraryApi)
  ]);
  await pageLibrary.assertActive();
  if (version !== loadVersion) return;
  const nextPdf = statuses || {};
  const previousPdf = pdfStorageStatuses;
  const previousCovers = coverStatuses;
  const previousMode = cloudMode;
  const nextCovers = data.coverStatuses || {};
  const sameRecords = recordsLoaded && records.length === data.books.length &&
    records.every((book,i) => book === data.books[i]);
  recordsLoaded = true;
  coverStatuses = nextCovers;
  cloudMode = data.ornaCloudProgressV1?.mode;
  pdfStorageStatuses = nextPdf;
  records = data.books;
  if (!sameRecords) return showRecords();

  // Background thumbnail updates must not replace focused controls or
  // rebuild all the other rows. Offscreen groups read the latest state.
  const rows = [...document.querySelectorAll('.compact-record')];
  for (const row of rows) {
    const book = mountedBooks.get(row);
    const id = book.id;
    if (previousMode === cloudMode &&
        cloudStoredLocal(book,nextPdf[id]) === cloudStoredLocal(book,previousPdf[id]) &&
        !recordListDataChanged({oldValue:previousCovers[id],newValue:nextCovers[id]})) continue;
    releaseCover(row);
    row.querySelector('.cover-mini').replaceWith(createCover(book));
    row.querySelector('.compact-body small').firstChild.textContent = detailLabel(book);
  }
  updatePdfCloudIcons(document,rows.map(row=>mountedBooks.get(row)),nextPdf,previousPdf,t,retryScopedPdfStorage);
}

const refreshRecords = coalesceRefresh(async () => {
  if (!$('#view-records').hidden) await loadRecords(++loadVersion);
});

const refreshView=createViewRefresh(()=>refreshRecords().catch(reportLoadError));

function load() {
  return $('#view-records').hidden ? loadAdd(++loadVersion) : refreshRecords();
}

function reportLoadError(error) {
  if ($('#view-records').hidden) message(translateError(error));
  else {
    const node = $('#reading-status-error');
    node.hidden = false;
    node.textContent = translateError(error);
  }
}

function coverFor(book, target) {
  const cloudCover=cloudCoverPresentation(book,coverStatuses[book.id],cloudMode);
  if(!book.url&&!cloudStoredLocal(book,pdfStorageStatuses[book.id])&&!cloudCover)return;
  coverObjectUrl(book,{cache:pageLibrary.cache,cacheIdentity:pageLibrary.cacheIdentity(book.id)}).then(url => {
    if (!target.isConnected) { if (url) URL.revokeObjectURL(url); return; }
    if (!url) {
      if ((cloudCover||shouldRecoverCover(coverStatuses[book.id], { missing: true })) && !coverAttempts.has(book.id)) {
        coverAttempts.add(book.id);
        command('recover-cover', { bookId: book.id }).catch(console.warn);
      }
      return;
    }
    const status=coverStatuses[book.id];
    if(status?.state==='ready'&&shouldRecoverCover(status,{missingPageCount:missingCoverPageCount(book,status)})&&!coverAttempts.has(book.id)){
      coverAttempts.add(book.id);
      command('recover-cover',{bookId:book.id,missing:false}).catch(console.warn);
    }
    coverUrls.set(target,url);
    const img = document.createElement('img');
    img.alt = '';
    img.src = url;
    target.replaceChildren(img);
  }).catch(console.warn);
}
const showRecords = createMenuSafeRender(document, renderRecords);
function renderRecords() {
  if ($('#view-records').hidden) return;
  renderReadingViews($('#reading-views'), records, readingView, view => {
    readingView = view;
    $('main').scrollTop = 0;
    showRecords();
    $('#reading-views').querySelector('[data-reading-view="' + view + '"]')?.focus();
  });
  const books = filterReadingRecords(records, {readingView}).sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
  $('#record-count').textContent = t('{0} 条',books.length);
  disposeRows?.();
  disposeRows = undefined;
  const list = $('#recent-records');
  list.replaceChildren();
  if (!books.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = records.length ? t('没有符合当前阅读状态的记录。') : t('打开网页或 PDF，然后点击浏览器工具栏中的 Orna 图标添加记录。');
    list.append(empty);
    return;
  }
  disposeRows = mountPopupRecords(list, books, createRecordRow, releaseCover);
}

function releaseCover(row) {
  const cover = row.querySelector('.cover-mini');
  const url = coverUrls.get(cover);
  if (url) URL.revokeObjectURL(url);
  coverUrls.delete(cover);
}

function createCover(book) {
  const cover = document.createElement('span');
  cover.className = 'cover-mini';
  cover.textContent = recordKind(book) === 'web' ? 'WEB' : 'PDF';
  if (recordKind(book) === 'web') renderWebFallback(book, cover);
  coverFor(book, cover);
  return cover;
}

function detailLabel(book) {
  const coverStatus = recordKind(book) === 'pdf' ? coverStatuses[book.id] : undefined;
  const cloudCover=cloudCoverPresentation(book,coverStatus,cloudMode);
  const coverLabel = cloudCover ? (coverStatus?.state==='ready'?'':cloudCover==='download-error'?t(' · 封面下载失败'):t(' · 封面下载中'))
    : coverStatus?.state === 'rendering' ? t(' · 封面生成中')
    : coverStatus?.state === 'permission-required' ? t(' · 封面待授权')
    : coverStatus?.state === 'error' ? t(' · 封面失败') : '';
  let label = `${t(recordLabel(book))} · ${date(book.lastOpenedAt)}${recordKind(book)==='pdf'?' · '+pdfPageLabel(book,coverStatus):''}${coverLabel}`;
  if(!book.url&&!cloudStoredLocal(book,pdfStorageStatuses[book.id]))label+=' · '+t('本地源路径不可用');
  return label;
}

function createRecordRow(book) {
  const row = document.createElement('div');
  row.className = 'compact-row';
  const cover = createCover(book);
  const body = document.createElement('span');
  body.className = 'compact-body';
  const title=createEditableTitle(document,book,{
    onSave:async title=>{
      await command('rename-record',{bookId:book.id,title});
      await load();
    },
    onError:error=>{
      const node=$('#reading-status-error');
      node.hidden=false;
      node.textContent=translateError(error);
    }
  });
  const detail = document.createElement('small');
  detail.textContent = detailLabel(book);
  const cloudIcon=createPdfCloudIcon(document,book,pdfStorageStatuses[book.id],t,retryScopedPdfStorage);
  if(cloudIcon)detail.append(' ',cloudIcon);
  body.append(title, detail);
  const {coverLink,button:arrow,open}=createRecordReadActions(document,book,cover,async()=>{
    try {await command('open-record',{bookId:book.id});}
    catch(error){const node=$('#reading-status-error');node.hidden=false;node.textContent=translateError(error);}
  },{compact:true});
  row.append(coverLink,body,arrow);
  // Preserve the existing compact row shortcut without opening a record
  // when interacting with its title editor or cloud retry control.
  row.addEventListener('click',event=>{
    if(event.target.closest('button,input,.inline-title-editor,.pdf-cloud-icon'))return;
    open();
  });
  const wrapper = document.createElement('div');
  wrapper.className = 'compact-record';
  wrapper.dataset.recordId=book.id;
  mountedBooks.set(wrapper,book);
  const menu = createReadingStatusMenu(document, book, {
    onStatus: async status => {
      await command('set-reading-status', {bookId:book.id, status});
      await load();
    },
    onError: error => {
      const node = $('#reading-status-error');
      node.hidden = false;
      node.textContent = translateError(error);
    }
  });
  wrapper.append(row, menu);
  return wrapper;
}

async function add() {
  if (busy) return;
  const target = targetDescriptor();
  const category = picker.value;
  const name = $('#new-category-name').value.trim();
  if ($('#add-current').disabled) return;
  const action = !target && mode === 'current' && category === NEW_CATEGORY
    ? {type:'create-category',params:{name}}
    : buildAddAction({target,mode,tabId:activeTab?.id,category,name});
  clearAddFeedback();
  const startedAt=Date.now();
  busy = true;
  ++linkVersion;
  pendingChanges = {};
  ++loadVersion;
  message('');
  renderAdd();
  // Enrollment never requests website access. Cover generation is background-only.
  try {
    const result = await command(action.type,action.params);
    // Use only the background's committed result. Membership events may
    // arrive before the reply, and must not delay the success feedback.
    if (result.book) {
      if (mode === 'current' || (!isReaderTab(activeTab?.url) && findTrackedRecord([result.book],activeTab?.url))) currentBook = result.book;
      if (mode === 'link') linkBook = result.book;
    }
    if (result.category) {
      addShelves.push(result.category);
      picker.refresh(categoryOptions(addShelves));
      picker.select(result.category.id);
      $('#new-category-name').value = '';
    }
    message(result.book ? result.added ? t('已添加到我的记录') : result.category ? t('已移至新类别') : t('该记录已存在') : t('类别已创建'));
    if(pageLibrary.signedIn&&result.added&&result.book&&!$('#view-add').hidden){addQuotaBook=result.book.id;addQuota.track(result.book.id,startedAt);}
  } catch (error) { message('');popupFeedback.error(translateError(error)); }
  finally {
    busy = false;
    renderAdd();
    if (!$('#view-add').hidden) refreshAdd(pendingChanges);
    pendingChanges = undefined;
  }
}
$('#add-mode-toggle').addEventListener('click',()=>{
  clearAddFeedback();
  mode = mode === 'current' ? 'link' : 'current';
  message('');
  if (mode === 'current') {
    const existing = currentBook;
    if (existing && picker.value !== NEW_CATEGORY) picker.select(existing.shelfId);
  }
  refreshLink();
  if (mode === 'link') $('#online-url').focus();
});
$('#online-url').addEventListener('input',()=>{ clearAddFeedback();message(''); refreshLink(); });
$('#new-category-name').addEventListener('input',()=>{ clearAddFeedback();message(''); renderAdd(); });
$('#add-form').addEventListener('submit',event=>{
  event.preventDefault();
  add().catch(error=>{message('');popupFeedback.error(translateError(error));});
});
function refreshAdd(changes) {
  if (addNeedsRefresh(changes, {url:activeTab?.url,shelves:addShelves,existing:currentBook}) ||
      mode === 'link' && addNeedsRefresh(changes, {url:targetDescriptor()?.url,shelves:addShelves,existing:linkBook})) {
    load().catch(reportLoadError);
  } else if (currentBook && changes.coverStatuses) {
    const {oldValue,newValue} = changes.coverStatuses;
    if (recordListDataChanged({oldValue:oldValue?.[currentBook.id],newValue:newValue?.[currentBook.id]}))
      renderAdd();
  }
}

libraryApi.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if ($('#view-records').hidden) {
    if (busy) Object.assign(pendingChanges, changes);
    else refreshAdd(changes);
    return;
  }
  if (changes.libraryReset) {
    ++loadVersion;
    recordsLoaded = false;
  }
  snapshots.invalidate(changes);
  if (changes.libraryReset || recordChanges(changes) || changes.coverStatuses ||
      (changes.ornaCloudProgressV1 && changes.ornaCloudProgressV1.oldValue?.mode !== changes.ornaCloudProgressV1.newValue?.mode) ||
      pdfStorageUiChanged(changes[PDF_STORAGE_KEY]) || recordListDataChanged(changes.swordlabAccountCredential))
    refreshView(changes);
});
load().catch(reportLoadError);
