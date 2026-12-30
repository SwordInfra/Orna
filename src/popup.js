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
import { initLocale, t, translateError, categoryDisplayName } from './i18n.mjs';
import { installCoverAuthorization } from './cover-authorization.mjs';
import { installAbout, installSettings } from './about.mjs';
import { createEditableTitle } from './rename-ui.mjs';
import { filterReadingRecords } from './reading-status.mjs';
import {createRecordReadActions} from './record-actions.mjs';
import {pdfPageInfo,pdfPageLabel,recordIcon} from './record-presentation.mjs';
import {homeCover,relativeTime} from './recent-reading.mjs';
import {createPopupMenus,renderPopupViews,updatePopupProgress} from './popup-record-view.mjs';
import { installReadingMenuDismiss, createMenuSafeRender } from './reading-status-ui.mjs';
import { renderWebFallback } from './web-covers.mjs';
import {cloudReaderKey} from './reader/route.mjs';
import {describeCurrentTab} from './reader/mime.mjs';
import { deriveRecordTitle, findTrackedRecord, recordKind, recordLabel, MAX_RECORD_TITLE_LENGTH } from './core.mjs';
const isReaderTab=url=>Boolean(cloudReaderKey(url));
import {validateCategoryName,assertCategoryUnique} from './category-management.mjs';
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
const editor = $('#new-category-panel');
const categoryInput = $('#new-category-name');
const confirmCategory = $('#confirm-category');
let pendingName;
function categoryOptions(shelves) {
  const options = (shelves.length ? shelves : [{id:'reading',name:'未分类'}])
    .map(c=>({id:c.id,name:categoryDisplayName(c)}));
  if (pendingName) options.push({id:NEW_CATEGORY,name:pendingName});
  return options;
}
const picker = createOptionPicker($('#add-category-picker'), {
  options: categoryOptions([]),
  optionIcon: $('#category-label svg'),
  footerAction: {label:t('新建分类'),onClick:openCategoryEditor},
  onSelect(value) {
    if (value !== NEW_CATEGORY && pendingName) {
      pendingName = undefined;
      picker.refresh(categoryOptions(addShelves));
    }
    renderAdd();
  }
});
const createCategory = $('#add-category-picker .category-footer-action');
createCategory.dataset.optionId = NEW_CATEGORY;
const categoryCount = document.createElement('small');
createCategory.append(categoryCount);
createCategory.querySelector('svg').replaceChildren(document.createElementNS('http://www.w3.org/2000/svg','path'));
createCategory.querySelector('path').setAttribute('d','M5 12h14M12 5v14');
const categoryTrigger = $('#add-category-picker .category-trigger');
categoryTrigger.prepend($('#category-label'));
categoryTrigger.querySelector(':scope > span:nth-child(2)').id = 'popup-category-value';
categoryTrigger.setAttribute('aria-labelledby','category-label popup-category-value');
let activeTab, currentTarget, pendingChanges;
let mode = 'current';
let fileAllowed = false;
let busy = false;
let loadVersion = 0;
let addQuotaBook=null,addQuotaReason=null;
const popupFeedback=installPopupAddFeedback(document);
const addQuota=createAddQuotaFeedback(libraryApi,{
  isActive:()=>!$('#view-add').hidden,
  onChange:(id,reason)=>{if(id!==addQuotaBook)return;addQuotaReason=reason;renderAdd();}
});
function clearAddFeedback(){addQuota.clear();addQuotaBook=addQuotaReason=null;popupFeedback.clear();}

function targetDescriptor() {
  return mode==='current'?currentTarget:resolveAddTarget({mode,url:$('#online-url').value});
}
// Each mode owns its draft. A storage refresh or category change must not
// overwrite typing, and a new URL must never inherit the previous title.
const currentName=$('#current-title-input'),linkName=$('#link-title');
const editName=$('#edit-current-title');
currentName.maxLength=linkName.maxLength=MAX_RECORD_TITLE_LENGTH;
let currentUrl,linkUrl,beforeEdit;
function showCurrentTitle(title) {
  const label=$('#current-title');
  label.textContent=title;
  label.classList.toggle('long-title',title.length>10);
  editName.title=editName.disabled?title:t('修改标题：{0}',title);
  editName.setAttribute('aria-label',editName.title);
}
editName.addEventListener('click',()=>{
  beforeEdit=currentName.value;
  editName.hidden=true;
  currentName.hidden=false;
  currentName.focus();
  currentName.select();
});
currentName.addEventListener('blur',()=>{
  if(currentName.hidden)return;
  currentName.value=currentName.value.trim()||currentName.defaultValue;
  showCurrentTitle(currentName.value);
  currentName.hidden=true;
  editName.hidden=false;
});
currentName.addEventListener('keydown',event=>{
  if(event.isComposing||event.keyCode===229||!['Escape','Enter'].includes(event.key))return;
  event.preventDefault();
  if(event.key==='Escape')currentName.value=beforeEdit;
  currentName.blur();
  editName.focus();
});
function openCategoryEditor() {
  editor.hidden = false;
  categoryInput.disabled = false;
  categoryInput.value = '';
  categoryInput.setCustomValidity('');
  confirmCategory.disabled = true;
  renderAdd();
  categoryInput.focus();
}
function closeCategoryEditor() {
  if (editor.hidden) return;
  editor.hidden = true;
  categoryInput.disabled = true;
  renderAdd();
}
function stageCategory() {
  try {
    const name = validateCategoryName(categoryInput.value);
    assertCategoryUnique(addShelves,name);
    // The category and record are committed together on explicit submission.
    pendingName = name;
    picker.refresh(categoryOptions(addShelves));
    picker.select(NEW_CATEGORY);
    closeCategoryEditor();
    categoryTrigger.focus({preventScroll:true});
  } catch (error) {
    categoryInput.setCustomValidity(translateError(error));
    categoryInput.reportValidity();
  }
}
categoryInput.addEventListener('input',()=>{
  categoryInput.setCustomValidity('');
  confirmCategory.disabled = !categoryInput.value.trim();
});
confirmCategory.addEventListener('click',stageCategory);
editor.addEventListener('keydown',event=>{
  if (event.isComposing || event.keyCode===229) return;
  if (event.key==='Enter') {
    event.preventDefault();
    if (!confirmCategory.disabled) stageCategory();
  } else if (event.key==='Escape') {
    event.preventDefault();
    closeCategoryEditor();
    categoryTrigger.focus({preventScroll:true});
  }
});
categoryTrigger.addEventListener('click',()=>{
  closeCategoryEditor();
  if (categoryTrigger.getAttribute('aria-expanded')!=='true') return;
  const selected = $('#add-category-picker .is-selected');
  selected?.focus({preventScroll:true});
  selected?.scrollIntoView({block:'nearest'});
});
document.addEventListener('click',event=>{
  if (!event.target.closest('.compact-category-row')) closeCategoryEditor();
});

const icons = {
  mark:$('#add-current svg'), link:$('#add-mode-toggle svg'), folder:$('#category-label svg')
};
function setLabel(node,icon,text) {
  const label = document.createElement('span');
  label.textContent = text;
  node.replaceChildren(label);
  if (icon) node.prepend(icons[icon]?.cloneNode(true) || recordIcon(document,icon,''));
}
function renderAdd() {
  const current = mode === 'current';
  const target = targetDescriptor();
  const existing = current ? currentBook : linkBook;
  const creating = picker.value === NEW_CATEGORY;
  const saved = Boolean(existing && (existing.shelfId || 'reading') === picker.value);
  const fileBlocked = Boolean(target?.url.startsWith('file:') && !fileAllowed);
  const standalone = current && creating && !target && !existing;
  $('#current-file').hidden = !current;
  $('#link-fields').hidden = current;
  $('#online-url').disabled = current || busy;
  $('#online-url').required = !current;
  $('#link-hint').textContent = !current && $('#online-url').value && !target
    ? t('请输入有效的 http 或 https 链接') : t('仅处理你主动提交的链接');
  $('#file-hint').hidden = !current || !fileBlocked;
  setLabel($('#add-mode-toggle'),current?'link':'arrowLeft',current?t('添加其他链接'):t('返回当前页面'));
  $('#add-mode-toggle').disabled = busy;
  picker.setDisabled(busy);
  categoryCount.textContent = t('共 {0} 个分类',addShelves.length);
  $('#popup-category-value').title = $('#popup-category-value').textContent;
  const button = $('#add-current');
  button.classList.toggle('is-saved',saved);
  const disabled = busy || $('#view-add').ariaBusy === 'true' || saved ||
    fileBlocked || (!target && !standalone && (!existing || creating));
  button.classList.toggle('editing',!disabled && !editor.hidden);
  button.disabled = disabled || !editor.hidden;
  const caption = busy ? t('正在添加…') : saved ? t('已添加到书架') : existing ? t('移动到所选分类') :
    standalone ? t('新建分类') : current ? t('添加到书架') : t('添加链接');
  setLabel(button,saved?'check':existing?'folder':current?'mark':'link',caption);
  if (saved && existing.id===addQuotaBook && addQuotaReason) {
    popupFeedback.render(addQuotaReason);
    message('');
  } else if (button.classList.contains('is-local-only') || addQuotaBook && addQuotaReason===null) {
    popupFeedback.clear();
  }
  if (!current) {
    const url=!existing&&target?.url;
    if(linkUrl!==url){
      linkUrl=url;
      linkName.value=linkName.defaultValue=url?deriveRecordTitle(null,target):'';
    }
    linkName.hidden=$('#link-title-label').hidden=!url;
    linkName.disabled=busy||!url;
    $('#link-hint').hidden=Boolean(url);
    return;
  }
  const display = existing || target;
  const title = existing?.title || (target ? deriveRecordTitle(activeTab,target) : t('当前页面无法收藏'));
  $('#current-file').classList.toggle('blocked',!display);
  const url=!existing&&target?.url;
  if(currentUrl!==url){
    currentUrl=url;
    currentName.hidden=true;
    editName.hidden=false;
    currentName.value=currentName.defaultValue=url?title:'';
  }
  editName.disabled=currentName.disabled=busy||!url||fileBlocked;
  showCurrentTitle(currentName.value||title);
  const local = display?.type==='local' || display?.url?.startsWith('file:');
  const pdf = display && recordKind(display)==='pdf';
  const kind = $('#current-kind');
  kind.hidden = false;
  setLabel(kind,!display?'info':pdf?'file':'globe',
    display ? t(recordLabel({...display,type:local?'local':'online'})) : t('浏览器页面'));
  const source = !display ? t('试试添加其他链接') : local ? t('本地文件') : new URL(display.url||activeTab.url).hostname;
  const progress = pdf && existing && pdfPageInfo(existing).total ? ' · '+pdfPageLabel(existing) : '';
  setLabel($('#current-source'),!display?null:local?'folder':'globe',source+progress);
}
let records = [];
let readingView = 'all';
let coverStatuses = {},cloudMode;
const coverUrls = new Map();
const mountedBooks = new WeakMap();
let disposeRows;
const coverAttempts = new Set();
function date(time) { return Number.isFinite(time) && time > 0 ? relativeTime(time, Date.now()) : t('尚未打开'); }
let messageTimer;
function message(value) {
  clearTimeout(messageTimer);
  $('#add-status').textContent = value;
  if (value) messageTimer = setTimeout(()=>message(''),2000);
}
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
    tab.tabIndex = selected ? 0 : -1;
    tab.classList.toggle('active', selected);
    tab.setAttribute('aria-selected', String(selected));
  });
  picker.close();
  closeCategoryEditor();
  $('main').scrollTop = 0;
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

$('.top-tabs').addEventListener('keydown',event=>{
  if (!['ArrowLeft','ArrowRight'].includes(event.key)) return;
  event.preventDefault();
  const tab = $('.top-tab:not(.active)');
  tab.focus();
  tab.click();
});

const store = createRecordStore(libraryApi.storage.local);
let snapshots = createLibrarySnapshotReader(store);
let currentBook, linkBook, linkVersion = 0, addShelves = [], recordsLoaded = false, refreshedProgress = false;

// A pasted URL can change again before its lookup completes. Keep Enter
// responsive: the transaction always checks the submitted address itself.
function refreshLink() {
  const version = ++linkVersion;
  const target = mode === 'link' && targetDescriptor();
  const previous = linkBook;
  linkBook = undefined;
  renderAdd();
  if (!target) return;
  store.findTracked(target.url).then(book=>{
    if (version !== linkVersion || busy) return;
    if (book && (book.id!==previous?.id || book.shelfId!==previous?.shelfId) && !pendingName) picker.select(book.shelfId);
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
  const changed = existing?.id !== currentBook?.id || existing?.shelfId !== currentBook?.shelfId;
  currentBook = existing;
  picker.refresh(categoryOptions(shelves));
  if (mode === 'current' && existing && changed && !busy && !pendingName) picker.select(existing.shelfId);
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
    const body = row.querySelector('.compact-body');
    const caption = body.querySelector('small').firstChild;
    caption.title = caption.textContent = detailLabel(book);
    updatePopupProgress(body,book,nextCovers[id]);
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
  renderPopupViews($('#reading-views'), records, readingView, view => {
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
    empty.prepend(recordIcon(document,'book'));
    list.append(empty);
    return;
  }
  disposeRows = mountPopupRecords(list, books, createRecordRow, row=>{
    const menu=row.querySelector('.record-more-menu[open]');
    if(menu)menu.open=false;
    releaseCover(row);
  });
}

function releaseCover(row) {
  const cover = row.querySelector('.cover-mini');
  const url = coverUrls.get(cover);
  if (url) URL.revokeObjectURL(url);
  coverUrls.delete(cover);
}

function createCover(book) {
  const web = recordKind(book) === 'web';
  const cover = web ? document.createElement('span')
    : homeCover($('#recent-records'), book, book.id.charCodeAt(book.id.length-1)%6, {});
  cover.classList.add('cover-mini');
  if (web) renderWebFallback(book, cover);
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
  const page = recordKind(book)==='pdf' ? pdfPageLabel(book,coverStatus)+' · ' : '';
  let label = page+date(book.lastOpenedAt)+coverLabel;
  if(!book.url&&!cloudStoredLocal(book,pdfStorageStatuses[book.id]))label+=' · '+t('本地源路径不可用');
  return label;
}

function createRecordRow(book) {
  const row = document.createElement('div');
  row.className = 'compact-row';
  const cover = createCover(book);
  const body = document.createElement('span');
  body.className = 'compact-body';
  const {coverLink,button,open}=createRecordReadActions(document,book,cover,async()=>{
    try {await command('open-record',{bookId:book.id});}
    catch(error){reportLoadError(error);}
  },{compact:true});
  const editorForm=document.createElement('form');
  const title=createEditableTitle(document,book,{
    onOpen:open,editorForm,
    onSave:async title=>{
      await command('rename-record',{bookId:book.id,title});
      await load();
    },
    onError:reportLoadError
  });
  const detail = document.createElement('small');
  const caption = document.createElement('span');
  caption.title = caption.textContent = detailLabel(book);
  detail.append(caption);
  const cloudIcon=createPdfCloudIcon(document,book,pdfStorageStatuses[book.id],t,retryScopedPdfStorage);
  if(cloudIcon)detail.append(' ',cloudIcon);
  body.append(title, detail);
  updatePopupProgress(body,book,coverStatuses[book.id]);
  row.append(coverLink,body);
  // The cover, title and cloud retry control handle their own clicks.
  row.addEventListener('click',event=>{
    if(event.target.closest('button,.pdf-cloud-icon'))return;
    open();
  });
  const wrapper = document.createElement('div');
  wrapper.className = 'compact-record';
  wrapper.dataset.recordId=book.id;
  mountedBooks.set(wrapper,book);
  const menus = createPopupMenus(document,book,{
    title,button,editorForm,
    getShelves:()=>store.shelves(),
    createCategory:name=>command('create-category',{name}),
    onMove:async shelfId=>{
      await command('move-book',{bookId:book.id,shelfId});
      await load();
    },
    onStatus: async status => {
      await command('set-reading-status', {bookId:book.id, status});
      await load();
    },
    onError:reportLoadError
  });
  wrapper.append(row,...menus);
  return wrapper;
}

async function add() {
  if (busy) return;
  const target = targetDescriptor();
  const category = picker.value;
  const name = pendingName;
  const existing = mode === 'current' ? currentBook : linkBook;
  if ($('#add-current').disabled) return;
  const field=mode==='current'?currentName:linkName;
  const title=!existing&&field.value!==field.defaultValue?field.value:undefined;
  const action = existing && category !== NEW_CATEGORY
    ? {type:'move-book',params:{bookId:existing.id,shelfId:category}}
    : !target && mode === 'current' && category === NEW_CATEGORY
    ? {type:'create-category',params:{name}}
    : buildAddAction({target,mode,tabId:activeTab?.id,category,name,title});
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
    if (result.moved) result.book = {...existing,shelfId:category};
    if (result.book) {
      if (mode === 'current' || (!isReaderTab(activeTab?.url) && findTrackedRecord([result.book],activeTab?.url))) currentBook = result.book;
      if (mode === 'link') linkBook = result.book;
    }
    if (result.category) {
      pendingName = undefined;
      addShelves.push(result.category);
      picker.refresh(categoryOptions(addShelves));
      picker.select(result.category.id);
    } else if (result.book) picker.select(result.book.shelfId);
    message(result.moved ? t('已移动到所选分类') : result.book ? result.added ? t('已添加到我的记录') : result.category ? t('已移至新类别') : t('该记录已存在') : t('类别已创建'));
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
  closeCategoryEditor();
  clearAddFeedback();
  mode = mode === 'current' ? 'link' : 'current';
  message('');
  if (pendingName) {
    pendingName = undefined;
    picker.refresh(categoryOptions(addShelves));
  }
  picker.select(mode === 'current' && currentBook ? currentBook.shelfId : 'reading');
  refreshLink();
  if (mode === 'link') $('#online-url').focus();
});
$('#online-url').addEventListener('input',()=>{ clearAddFeedback();message(''); refreshLink(); });
$('#add-form').addEventListener('submit',event=>{
  event.preventDefault();
  add().catch(error=>{message('');popupFeedback.error(translateError(error));});
});
function refreshAdd(changes) {
  if (addNeedsRefresh(changes, {url:activeTab?.url,shelves:addShelves,existing:currentBook}) ||
      mode === 'link' && addNeedsRefresh(changes, {url:targetDescriptor()?.url,shelves:addShelves,existing:linkBook})) {
    load().catch(reportLoadError);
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
