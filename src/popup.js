import {mayAttemptLocalPdfRead} from './local-pdf-source.mjs';
import {getBrowserAdapter} from './browser/index.mjs';
import {hasVisualPermission,requestVisualPermission} from './browser/identity.mjs';
import {VISUAL_SESSIONS} from './browser/chrome-visual-progress.mjs';
import {createRecordStore,recordChanges} from './record-store.mjs';
import {cloudStoredLocal} from './core.mjs';
import {createPdfCloudIcon,readPdfStorageStatuses,retryPdfStorage,pdfStorageUiChanged,recordListDataChanged,updatePdfCloudIcons} from './pdf-storage-ui.mjs';
import {PDF_STORAGE_KEY} from './cloud-pdf-storage.mjs';
let pdfStorageStatuses={},loaded=false;
import {initTheme} from './theme.mjs';
import {installLibraryConsent} from './cloud-consent-ui.mjs';
import {installAccountEntry} from './account-entry.mjs';
import { initLocale, t, getLocale, translateError, categoryDisplayName } from './i18n.mjs';
import { installCoverAuthorization } from './cover-authorization.mjs';
import { installAbout, installSettings } from './about.mjs';
import {installNativeUpdateUI} from './native-update-ui.mjs';
import { createEditableTitle } from './rename-ui.mjs';
import { filterReadingRecords } from './reading-status.mjs';
import {createRecordReadActions} from './record-actions.mjs';
import { renderReadingViews, createReadingStatusMenu, installReadingMenuDismiss, createMenuSafeRender } from './reading-status-ui.mjs';
import { renderWebFallback } from './web-covers.mjs';
import { deriveRecordTitle, findTrackedRecord, recordKind, recordLabel, cloudReaderPath } from './core.mjs';
import { createOptionPicker } from './categories.mjs';
import { resolveAddTarget, buildAddAction, NEW_CATEGORY } from './popup-add.mjs';
import { coverObjectUrl } from './covers.mjs';
import { shouldRecoverCover, missingCoverPageCount } from './cover-state.mjs';

const $ = selector => document.querySelector(selector);
const theme = await initTheme();
const language = await initLocale();
installAccountEntry();
installSettings(document, language, undefined, {theme});
installAbout(document, chrome.runtime.getManifest());
installNativeUpdateUI();
installLibraryConsent();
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
let activeTab,cloudReader=null;
const adapter=getBrowserAdapter();
const visualSupported=Boolean(adapter.visualProgress);
const safariGeometry=adapter.geometryProgress?.(globalThis.browser||chrome);
let visualSessions={},visualPermission=false;
let mode = 'current';
let fileAllowed = false;
let busy = false;
let loadVersion = 0;
let previewVersion = 0;
let previewUrl;
let existingIdentity;
function targetDescriptor() {
  return resolveAddTarget({mode,tab:activeTab,url:$('#online-url').value});
}
function renderAdd() {
  const current = mode === 'current';
  const target = targetDescriptor();
  const alias=current&&cloudReaderPath(activeTab?.url);
  const aliasBook=alias&&cloudReader?.url===activeTab?.url?records.find(b=>b.id===cloudReader.bookId):null;
  const existing = aliasBook||(target && findTrackedRecord(records,target.url));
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
  button.disabled = busy || Boolean(alias) || fileBlocked || (!target && !(current && creating)) ||
    (creating && !$('#new-category-name').value.trim()) || Boolean(existing && !creating);
  button.textContent = busy ? t('正在添加…') : existing && !creating ? t('已添加') :
    creating && !target ? t('新建类别') : current ? t('添加当前记录') : t('添加链接');
  const visualBook=current&&(alias?aliasBook:findTrackedRecord(records,activeTab?.url));
  const showVisual=visualSupported&&Boolean(visualBook&&recordKind(visualBook)==='pdf'&&!fileBlocked);
  const visualEnabled=visualSessions[activeTab?.id]?.url===activeTab?.url&&Boolean(activeTab?.url);
  $('#chrome-visual-progress').hidden=!showVisual;
  $('#chrome-visual-progress').disabled=busy;
  $('#chrome-visual-progress').textContent=t(visualEnabled?'停止页码采集':visualPermission?'启用页码采集':'授权页码采集');
  $('#chrome-visual-note').hidden=!showVisual;
  const showGeometry=Boolean(safariGeometry&&visualBook&&recordKind(visualBook)==='pdf'&&(aliasBook||visualBook.url===target?.url));
  $('#safari-geometry-progress').hidden=!showGeometry;
  $('#safari-geometry-progress').disabled=busy;
  $('#safari-geometry-note').hidden=!showGeometry;
  if (!current) return;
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
  if (existing) coverObjectUrl(existing).then(url=>{
    if (!url) return;
    if (version !== previewVersion || mode !== 'current') { URL.revokeObjectURL(url); return; }
    previewUrl = url;
    const image = document.createElement('img');
    image.alt = '';
    image.src = url;
    cover.replaceChildren(image);
  }).catch(console.warn);
}
let records = [];
let readingView = 'all';
let coverStatuses = {};
const usedCoverUrls = new Set();
const coverAttempts = new Set();
function date(time) { return new Date(time).toLocaleDateString(getLocale()); }
function message(value) { $('#add-status').textContent = value; }
async function command(type, params = {}) {
  const response = await chrome.runtime.sendMessage({ namespace: 'weblibrary', type, ...params });
  if (!response?.ok) throw new Error(response?.error || t('操作失败'));
  return response;
}
function openLibrary(view = 'records') {
  chrome.runtime.openOptionsPage(() => {
    // options UI defaults to records; popup closes after opening it
    window.close();
  });
}
$('#expand').addEventListener('click', () => openLibrary());
$('#open-all').addEventListener('click', () => openLibrary());
document.querySelectorAll('.top-tab').forEach(button => button.addEventListener('click', () => {
  const view = button.dataset.view;
  document.querySelectorAll('.top-tab').forEach(tab => {
    const selected = tab.dataset.view === view;
    tab.classList.toggle('active', selected);
    tab.setAttribute('aria-selected', String(selected));
  });
  $('#view-add').hidden = view !== 'add';
  $('#view-records').hidden = view !== 'records';
  if (view === 'records') showRecords();
}));

async function load() {
  const version = ++loadVersion;
  const [tabs,data,allowed,pdfStatuses,visualData,visualGranted] = await Promise.all([
    chrome.tabs.query({active:true,currentWindow:true}),
    createRecordStore(chrome.storage.local).list(['shelves','coverStatuses']),
    mayAttemptLocalPdfRead(chrome),readPdfStorageStatuses(),
    visualSupported?chrome.storage.session.get(VISUAL_SESSIONS):{},
    visualSupported?hasVisualPermission(chrome):false
  ]);
  if (version !== loadVersion) return;
  const [tab] = tabs;
  let reader=null;
  if(cloudReaderPath(tab?.url)){
    try{reader=(await command('resolve-pdf-reader',{tabId:tab.id,expectedUrl:tab.url})).reader;}catch{}
  }
  if(version!==loadVersion)return;
  cloudReader=reader?{...reader,url:tab.url}:null;
  const nextRecords=(data.books||[]).filter(b=>b.tracked===true),nextPdf=pdfStatuses||{},previousPdf=pdfStorageStatuses;
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const pathlessChanged=nextRecords.some(b=>!b.url&&cloudStoredLocal(b,nextPdf[b.id])!==cloudStoredLocal(b,previousPdf[b.id]));
  const iconsOnly=loaded&&same(records,nextRecords)&&same(coverStatuses,data.coverStatuses||{})&&!pathlessChanged;
  loaded=true;
  activeTab = tab;
  visualSessions=visualData[VISUAL_SESSIONS]||{};
  visualPermission=visualGranted;
  fileAllowed = allowed;
  coverStatuses = data.coverStatuses || {};
  pdfStorageStatuses=pdfStatuses||{};
  records = (data.books || []).filter(book=>book.tracked === true);
  picker.refresh(categoryOptions(data.shelves || []));
  const existing = cloudReaderPath(tab?.url)?records.find(b=>b.id===cloudReader?.bookId):findTrackedRecord(records,tab?.url);
  if (mode === 'current' && existing && existingIdentity !== existing.id && !busy) picker.select(existing.shelfId);
  existingIdentity = existing?.id;
  renderAdd();
  if(iconsOnly)updatePdfCloudIcons(document,records,nextPdf,previousPdf,t,retryPdfStorage);
  else showRecords();
}
function coverFor(book, target) {
  if(!book.url&&!cloudStoredLocal(book,pdfStorageStatuses[book.id]))return;
  coverObjectUrl(book).then(url => {
    if (!target.isConnected) { if (url) URL.revokeObjectURL(url); return; }
    if (!url) {
      if (shouldRecoverCover(coverStatuses[book.id], { missing: true }) && !coverAttempts.has(book.id)) {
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
    usedCoverUrls.add(url);
    const img = document.createElement('img');
    img.alt = '';
    img.src = url;
    target.replaceChildren(img);
  }).catch(console.warn);
}
const showRecords = createMenuSafeRender(document, renderRecords);
function renderRecords() {
  renderReadingViews($('#reading-views'), records, readingView, view => {
    readingView = view;
    showRecords();
    $('#reading-views').querySelector('[data-reading-view="' + view + '"]')?.focus();
  });
  const books = filterReadingRecords(records, {readingView}).sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
  $('#record-count').textContent = t('{0} 条',books.length);
  usedCoverUrls.forEach(url => URL.revokeObjectURL(url));
  usedCoverUrls.clear();
  const list = $('#recent-records');
  list.replaceChildren();
  if (!books.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = records.length ? t('没有符合当前阅读状态的记录。') : t('还没有记录。在「添加记录」中收藏网页或 PDF。');
    list.append(empty);
    return;
  }
  for (const book of books) {
    const row = document.createElement('div');
    row.className = 'compact-row';
    const cover = document.createElement('span');
    cover.className = 'cover-mini';
    cover.textContent = recordKind(book) === 'web' ? 'WEB' : 'PDF';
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
    const coverStatus = recordKind(book) === 'pdf' ? coverStatuses[book.id] : undefined;
    const coverLabel = coverStatus?.state === 'rendering' ? t(' · 封面生成中')
      : coverStatus?.state === 'permission-required' ? t(' · 封面待授权')
      : coverStatus?.state === 'error' ? t(' · 封面失败') : '';
    detail.textContent = `${t(recordLabel(book))} · ${date(book.lastOpenedAt)}${recordKind(book)==='pdf'?' · '+(book.progress?t('第 {0} 页',book.progress.page):t('页码未记录')):''}${coverLabel}`;
    if(!book.url&&!cloudStoredLocal(book,pdfStorageStatuses[book.id]))detail.textContent+=' · '+t('本地源路径不可用');
    const cloudIcon=createPdfCloudIcon(document,book,pdfStorageStatuses[book.id],t,retryPdfStorage);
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
    if (recordKind(book) === 'web') renderWebFallback(book, cover);
    coverFor(book, cover);
    const wrapper = document.createElement('div');
    wrapper.className = 'compact-record';
    wrapper.dataset.recordId=book.id;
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
    list.append(wrapper);
  }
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
  busy = true;
  message('');
  renderAdd();
  // Enrollment never requests website access. Cover generation is background-only.
  try {
    const result = await command(action.type,action.params);
    if (result.category) {
      const {shelves=[]} = await chrome.storage.local.get('shelves');
      picker.refresh(categoryOptions(shelves));
      picker.select(result.category.id);
      $('#new-category-name').value = '';
    }
    message(result.book ? result.added ? t('已添加到我的记录') : result.category ? t('已移至新类别') : t('该记录已存在') : t('类别已创建'));
    await load();
  } catch (error) { message(translateError(error)); }
  finally { busy = false; renderAdd(); }
}
$('#chrome-visual-progress').addEventListener('click',async()=>{
  if(busy||!activeTab)return;
  busy=true;renderAdd();
  try{
    const enabled=visualSessions[activeTab.id]?.url===activeTab.url;
    if(!enabled&&!visualPermission){
      visualPermission=await requestVisualPermission(chrome);
      message(t(visualPermission?'已授权页码采集，请重新打开 Orna 后启用采集。':'未授权，仍可正常收藏。'));
      return;
    }
    const result=await command(enabled?'chrome-visual-stop':'chrome-visual-start',{tabId:activeTab.id,url:activeTab.url});
    message(t(result.enabled?(result.recognized?'已启用当前标签页页码采集':'已启用采集，暂未识别到页码。'):'已停止页码采集'));
    await load();
  }catch(error){message(translateError(error));}
  finally{busy=false;renderAdd();}
});
$('#safari-geometry-progress').addEventListener('click',async()=>{
  if(busy||!activeTab||!safariGeometry)return;
  const book=cloudReaderPath(activeTab.url)?records.find(b=>b.id===cloudReader?.bookId&&cloudReader.url===activeTab.url):findTrackedRecord(records,activeTab.url);
  if(!book||recordKind(book)!=='pdf')return;
  busy=true;renderAdd();
  try{
    message(t('正在读取 PDF 页面尺寸…'));
    await safariGeometry.start(activeTab,book,getLocale(),(kind,done,total)=>{
      message(t(kind==='bytes'?'正在读取 PDF：{0} / {1} bytes':'正在读取页面尺寸：{0} / {1}',done,total));
    });
    message(t('实验已启动，关闭弹窗后查看 PDF 页码面板。'));
  }catch(error){message(translateError(error));}
  finally{busy=false;renderAdd();}
});
$('#add-mode-toggle').addEventListener('click',()=>{
  mode = mode === 'current' ? 'link' : 'current';
  message('');
  if (mode === 'current') {
    const existing = cloudReaderPath(activeTab?.url)?records.find(b=>b.id===cloudReader?.bookId):findTrackedRecord(records,activeTab?.url);
    if (existing && picker.value !== NEW_CATEGORY) picker.select(existing.shelfId);
  }
  renderAdd();
  if (mode === 'link') $('#online-url').focus();
});
$('#online-url').addEventListener('input',()=>{ message(''); renderAdd(); });
$('#new-category-name').addEventListener('input',()=>{ message(''); renderAdd(); });
$('#add-form').addEventListener('submit',event=>{
  event.preventDefault();
  add().catch(error=>message(translateError(error)));
});
chrome.storage.onChanged.addListener((changes, area) => {
  if(area==='session'&&changes[VISUAL_SESSIONS]){visualSessions=changes[VISUAL_SESSIONS].newValue||{};renderAdd();}
  if (area === 'local' && (recordChanges(changes) || recordListDataChanged(changes.shelves) || recordListDataChanged(changes.coverStatuses) || pdfStorageUiChanged(changes[PDF_STORAGE_KEY]) || recordListDataChanged(changes.swordlabAccountCredential))) load().catch(console.error);
});
load().catch(error => { message(translateError(error)); });

command('refresh-native-progress').catch(()=>{});
