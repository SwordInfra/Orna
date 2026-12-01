import {createRecordStore,recordChanges} from './record-store.mjs';
import {cloudStoredLocal} from './core.mjs';
import {readPdfStorageStatuses,retryPdfStorage,pdfStorageUiChanged,recordListDataChanged,updatePdfCloudIcons} from './pdf-storage-ui.mjs';
import {PDF_STORAGE_KEY} from './cloud-pdf-storage.mjs';

import {installSettingsNavigation} from './settings-navigation.mjs';
import {initTheme} from './theme.mjs';
import {installLibraryConsent} from './cloud-consent-ui.mjs';
import {installAccountEntry} from './account-entry.mjs';
import { createToast } from './toast.mjs';
import { createLinkAddForm } from './link-add-form.mjs';
import { createLocalPdfBrowser, localPdfDirectory } from './local-pdf-browser.mjs';
import { initLocale, t, translateError, categoryDisplayName } from './i18n.mjs';
import { installCoverAuthorization } from './cover-authorization.mjs';
import { createCategoryManager } from './category-manager-ui.mjs';
import { categoryCounts } from './category-management.mjs';
import { installAbout, installSettings } from './about.mjs';
import { createAddCategoryMenu } from './library-add-ui.mjs';
import { createEditableTitle } from './rename-ui.mjs';
import { paginateRecords, renderPagination } from './record-pagination.mjs';
import { filterReadingRecords } from './reading-status.mjs';
import {createRecordReadActions} from './record-actions.mjs';
import {createRecordMetadata} from './record-presentation.mjs';
import { renderReadingViews, createReadingStatusMenu, installReadingMenuDismiss, createMenuSafeRender } from './reading-status-ui.mjs';
import { renderWebFallback } from './web-covers.mjs';
import { describeRecordUrl, deriveRecordTitle, findTrackedRecord, recordKind, recordLabel } from './core.mjs';
import { BACKUP_MAX_BYTES, inspectBackup } from './backup.mjs';
import { shouldRecoverCover, missingCoverPageCount } from './cover-state.mjs';
import { createCategoryPicker, createOptionPicker } from './categories.mjs';
import {
  coverObjectUrl,
  removeCover, canRenderCover
} from './covers.mjs';

const $ = selector => document.querySelector(selector);
const theme = await initTheme();
const language = await initLocale();
installAccountEntry();
const addToast = createToast(document);
$('#open-settings').addEventListener('click', () => show('settings'));
const settingsPage = installSettings(document, language, undefined, {inline:true,theme});
const settingsNavigation = installSettingsNavigation(document);
let recordsScrollTop=0;
$('#exit-settings').addEventListener('click',event=>{
  if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey||event.button!==0)return;
  event.preventDefault();
  show('records');
  $('#open-settings').focus({preventScroll:true});
});
installAbout(document, chrome.runtime.getManifest());
installLibraryConsent();
const coverAuthorization = installCoverAuthorization();
const backupInfo = $('#backup-info-dialog');
$('#backup-info').addEventListener('click',()=>backupInfo.showModal());
backupInfo.querySelector('[data-close-backup-info]').addEventListener('click',()=>backupInfo.close());

installReadingMenuDismiss(document);
const state = {
  view: 'records', readingView: 'all', page: 1, category: 'all', source: 'all', search: '',
  categories: [], records: [], knownPdfTabs: [], coverStatuses: {}, pdfStorageStatuses: {}
};
const urls = new Set();
const categoryPickers = [];
const coverAttempts = new Set();
let renderToken = 0;
let addMethod = 'tabs';
let tabQueryVersion=0;
let loadVersion=0,loaded=false;
const tabMenus=[];

function text(tag, className, content) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = content;
  return element;
}
async function command(type, params = {}) {
  const response = await chrome.runtime.sendMessage({ namespace: 'weblibrary', type, ...params });
  if (!response?.ok) throw new Error(response?.error || t('操作失败'));
  return response;
}
const relinkDialog=$('#relink-pdf-dialog');
const relinkPath=$('#relink-pdf-path');
let relinkBookId;
function openRelink(book){
  relinkBookId=book.id;
  relinkPath.value=book.url;
  $('#relink-pdf-result').textContent='';
  relinkDialog.showModal();
}
relinkDialog.querySelector('[data-close-relink]').addEventListener('click',()=>relinkDialog.close());
$('#relink-pdf-form').addEventListener('submit',async event=>{
  event.preventDefault();
  const submit=relinkDialog.querySelector('button[type="submit"]');
  submit.disabled=true;
  try{await command('relink-local-pdf',{bookId:relinkBookId,path:relinkPath.value});await load();relinkDialog.close();}
  catch(error){$('#relink-pdf-result').textContent=translateError(error);}
  finally{submit.disabled=false;}
});
function resetRecordScroll() { $('#records-scroll').scrollTop = 0; }
function show(view) {
  const enteringSettings=view==='settings'&&state.view!=='settings';
  const previousView=state.view;
  if (previousView==='records'&&view!=='records') recordsScrollTop=$('#records-scroll').scrollTop;
  state.view = view;
  document.querySelectorAll('.top-tab').forEach(button => {
    const active = button.dataset.view === view;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
  });
  $('#view-add').hidden = view !== 'add';
  $('#view-records').hidden = view !== 'records';
  $('#view-settings').hidden = view !== 'settings';
  $('.library-tabs').hidden = view === 'settings';
  $('#settings-nav').hidden = view !== 'settings';
  $('#exit-settings').hidden = view !== 'settings';
  $('.library-about-entry').hidden = view === 'settings';
  if (view==='records'&&previousView!=='records') $('#records-scroll').scrollTop=recordsScrollTop;
  if (enteringSettings) settingsNavigation.reset();
  $('#open-settings').setAttribute('aria-pressed',String(view==='settings'));
  if (view !== 'settings' && settingsPage.open) settingsPage.close();
  if (view === 'settings') window.history.replaceState(null,'',window.location.pathname+window.location.search+'#settings');
  else if (window.location.hash === '#settings') window.history.replaceState(null,'',window.location.pathname+window.location.search);
  if (view !== 'add') for(const menu of document.querySelectorAll('#view-add .add-category-menu[open]')) menu.open=false;
  if (view !== 'add') linkForm.close();
  if (view === 'add') { linkForm.refresh(state.categories); findOpenedPdfs().catch(addError); }
}
document.querySelectorAll('.top-tab').forEach(button => button.addEventListener('click', () => show(button.dataset.view)));
const categoryFilter = createOptionPicker($('#category-filter'), {
  options: [{id:'all', name:t('全部类别')}],
  footerAction: {label:t('管理类别'), onClick:()=>categoryManager.open($('#category-filter .category-trigger'))},
  onSelect(category) {
    if (state.category !== category) { state.page = 1; state.source = 'all'; sourcePicker.select('all'); resetRecordScroll(); }
    state.category = category;
    render();
  }
});
const sourcePicker = createOptionPicker($('#source-filter'), {
  options: [
    { id: 'all', name: t('全部类型') },
    { id: 'web', name: t('网页') },
    { id: 'local', name: t('本地 PDF') },
    { id: 'online', name: t('在线 PDF') }
  ],
  onSelect(source) {
    if (state.source !== source) { state.page = 1; resetRecordScroll(); }
    state.source = source;
    render();
  }
});

const categoryManager = createCategoryManager(document,{
  getData:()=>({categories:state.categories,records:state.records}),
  onCreate:async name=>{ await command('create-category',{name}); await load(); },
  onRename:async (shelfId,name)=>{ await command('rename-category',{shelfId,name}); await load(); },
  onDelete:async shelfId=>{ await command('delete-category',{shelfId}); await load(); }
});

async function load() {
  const version=++loadVersion;
  const [data,pdfStatuses] = await Promise.all([createRecordStore(chrome.storage.local).list(['shelves','coverStatuses']),readPdfStorageStatuses()]);
  if(version!==loadVersion) return;
  const nextRecords=(data.books||[]).filter(book=>book.tracked===true);
  const nextCategories=data.shelves?.length?data.shelves:[{id:'reading',name:'未分类'}];
  const nextCovers=data.coverStatuses||{},nextPdf=pdfStatuses||{};
  const previousPdf=state.pdfStorageStatuses;
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const pathlessChanged=nextRecords.some(b=>!b.url&&cloudStoredLocal(b,nextPdf[b.id])!==cloudStoredLocal(b,previousPdf[b.id]));
  const iconsOnly=loaded&&same(state.records,nextRecords)&&same(state.categories,nextCategories)&&same(state.coverStatuses,nextCovers)&&!pathlessChanged;
  if(iconsOnly){
    state.pdfStorageStatuses=nextPdf;
    updatePdfCloudIcons(document,nextRecords,nextPdf,previousPdf,t,retryPdfStorage);
    return;
  }
  loaded=true;
  state.records = nextRecords;
  state.categories = data.shelves?.length ? data.shelves : [{ id: 'reading', name: '未分类' }];
  state.coverStatuses = data.coverStatuses || {};
  state.pdfStorageStatuses=pdfStatuses||{};
  refreshAddRows();
  linkForm.refresh(state.categories);
  categoryManager.refresh();
  render();
}
function addError(error) { addToast.error(translateError(error) || String(error)); }
function setAddMethod(method) {
  addMethod=method;
  for(const button of document.querySelectorAll('[data-add-method]')) {
    const active=button.dataset.addMethod===method;
    button.classList.toggle('active',active);
    button.setAttribute('aria-pressed',String(active));
  }
  for(const menu of document.querySelectorAll('#view-add .add-category-menu[open]')) menu.open=false;
  $('#opened-pdfs').hidden=method!=='tabs';
  $('#opened-count').hidden=method!=='tabs';
  linkForm.close();
  $('#add-link-fields').hidden=method!=='link';
  addToast.clearError();
  if(method==='link') $('#online-url').focus();
}
document.querySelectorAll('[data-add-method]').forEach(button=>button.addEventListener('click',()=>setAddMethod(button.dataset.addMethod)));
function categoryName(book) { return categoryDisplayName(state.categories.find(c=>c.id===book.shelfId)) || t('未分类'); }
function refreshAddRows() {
  let unsaved=0;
  for(const {descriptor,menu,meta,base} of tabMenus) {
    const saved=findTrackedRecord(state.records,descriptor.url);
    menu.setSaved(Boolean(saved));
    meta.textContent=base+(saved?' · '+categoryName(saved):'');
    if(!saved) unsaved++;
  }
  $('#opened-count').textContent=tabMenus.length ? t('{0} 个尚未收藏的页面',unsaved) : '';
}
async function findOpenedPdfs() {
  const version=++tabQueryVersion;
  const [tabs,allowed]=await Promise.all([chrome.tabs.query({}),chrome.extension.isAllowedFileSchemeAccess()]);
  if(version!==tabQueryVersion) return;
  const target = $('#opened-pdfs');
  target.replaceChildren();
  tabMenus.length=0;
  const seen=new Set();
  for (const tab of tabs) {
    const descriptor=describeRecordUrl(tab.url);
    if(!descriptor||seen.has(descriptor.url)||findTrackedRecord(state.records,descriptor.url)) continue;
    seen.add(descriptor.url);
    const title=deriveRecordTitle(tab,descriptor);
    const row=text('div','open-pdf-row','');
    const icon=text('div','source-icon',descriptor.kind==='web'?'WEB':'PDF');
    if(descriptor.kind==='web') renderWebFallback({...descriptor,title},icon);
    const info=text('div','open-pdf-info','');
    const heading=text('strong','',title);
    heading.title=title;
    const base=t(recordLabel({...descriptor,type:descriptor.url.startsWith('file:')?'local':'online'}))+' · '+
      (descriptor.url.startsWith('file:')?t('本地文件'):new URL(descriptor.url).hostname);
    const meta=text('small','',base);
    info.append(heading,meta);
    const blocked=descriptor.url.startsWith('file:')&&!allowed;
    const menu=createAddCategoryMenu(document,{
      getCategories:()=>state.categories,
      canOpen:()=>!blocked,
      onAdd:choice=>enroll('enroll-current',{tabId:tab.id,expectedUrl:descriptor.url},choice),
      onError:addError
    });
    if(blocked) { menu.querySelector('summary').title=t('请在扩展详情中开启允许访问文件网址'); meta.textContent=base+t(' · 需文件访问授权'); }
    tabMenus.push({descriptor,menu,meta,base:meta.textContent});
    row.append(icon,info,menu);
    target.append(row);
  }
  if(!tabMenus.length) target.append(text('p','empty',t('没有尚未收藏的网页或 PDF。')));
  refreshAddRows();
}
const linkForm=createLinkAddForm(document,{
  getRecords:()=>state.records,
  onAdd:(url,choice)=>enroll('enroll-link',{url},choice),
  onError:addError,
  onClear:()=>{ addToast.clearError(); }
});
const localBrowser=createLocalPdfBrowser({
  onSelect(url) {
    show('add');
    setAddMethod('link');
    linkForm.setUrl(url);
  },
  onError:addError
});
$('#browse-local-pdf').addEventListener('click',()=>{
  linkForm.close();
  addToast.clearError();
  localBrowser.open(localPdfDirectory(state.records)).catch(addError);
});

async function enroll(type,details,choice) {
  addToast.clearError();
  // Enrollment never requests website access. Cover generation is background-only.
  const enrollment=choice.name!==undefined
    ? command('create-category-and-enroll',{...details,name:choice.name})
    : command(type,{...details,shelfId:choice.shelfId});
  const result=await enrollment;
  await load();
  if(result.added || (type==='enroll-current' && result.category)) addToast.success(t('添加成功'));
  else if(type==='enroll-current') addError(new Error('该记录已存在'));
  return result;
}
$('#search').addEventListener('input', () => { state.search = $('#search').value.toLocaleLowerCase(); state.page = 1; resetRecordScroll(); render(); });

// Backups are deliberately explicit: never send private PDF paths or links
// to any server, and never clear existing records during an import.
let exportErrorTimer;
function clearExportError() {
  clearTimeout(exportErrorTimer);
  $('#export-error').hidden = true;
  $('#export-error').textContent = '';
}
function showExportError(message) {
  clearExportError();
  $('#export-error').hidden = false;
  $('#export-error').textContent = message;
  exportErrorTimer = setTimeout(clearExportError, 4000);
}
$('#export-backup').addEventListener('click', async () => {
  const button = $('#export-backup');
  button.disabled = true;
  clearExportError();
  try {
    const { backup,warning } = await command('export-backup');
    inspectBackup(backup);
    const data = new Blob([JSON.stringify(backup)], { type: 'application/json' });
    const url = URL.createObjectURL(data);
    try {
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'Orna-backup-' + new Date().toISOString().slice(0, 10) + '.json';
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
    } finally {
      // Keep the blob URL alive until the browser has started the download.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }
    if(warning)showExportError(t('未能刷新页码，已导出上次记录的进度。'));
  } catch (error) {
    showExportError(t('导出失败：{0}',translateError(error)));
  } finally {
    button.disabled = false;
  }
});

$('#import-backup').addEventListener('click', () => $('#backup-file').click());
$('#backup-file').addEventListener('change', async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  const button = $('#import-backup');
  button.disabled = true;
  try {
    if (file.size > BACKUP_MAX_BYTES) throw new Error(t('备份文件超过 10 MB 限制'));
    let backup;
    try { backup = JSON.parse(await file.text()); }
    catch { throw new Error(t('备份 JSON 文件无法解析')); }
    const details = inspectBackup(backup);
    if (!confirm(t('即将导入 {0} 条阅读记录和 {1} 个类别。将与当前数据合并，不会删除现有记录。是否继续？',details.records,details.categories))) return;
    $('#backup-status').textContent = t('正在恢复阅读记录…');
    const result = await command('import-backup', { backup });
    await load();
    $('#backup-status').textContent = t('恢复完成：新增 {0} 条记录、{1} 个类别；{2} 条已有记录已安全合并。',result.addedRecords,result.addedCategories,result.existingRecords);
  } catch (error) {
    $('#backup-status').textContent = t('导入失败：{0}',translateError(error));
  } finally {
    button.disabled = false;
    event.target.value = '';
  }
});


function renderFilters() {
  const counts = categoryCounts(state.records);
  const options = [{id:'all', name:t('全部类别'),count:state.records.length}, ...state.categories.map(c=>({...c,name:categoryDisplayName(c),count:counts.get(c.id)||0}))];
  categoryFilter.refresh(options);
  if (state.category !== categoryFilter.value) {
    state.page = 1;
    resetRecordScroll();
    state.source = 'all';
    sourcePicker.select('all');
  }
  state.category = categoryFilter.value;
  const category = state.categories.find(c=>c.id===state.category);
  $('#category-context').hidden = !category;
  if (!category) {
    state.source = 'all';
    sourcePicker.select('all');
  } else {
    $('#category-context-name').textContent = categoryDisplayName(category);
    $('#category-context-count').textContent = t('{0} 条记录',counts.get(category.id)||0);
  }
}
const render = createMenuSafeRender(document, renderRecords);
function renderRecords() {
  renderToken++;
  for (const picker of categoryPickers) picker.destroy();
  categoryPickers.length = 0;
  for (const url of urls) URL.revokeObjectURL(url);
  urls.clear();
  renderFilters();
  renderReadingViews($('#reading-views'), state.records, state.readingView, view => {
    if (state.readingView !== view) { state.page = 1; resetRecordScroll(); }
    state.readingView = view;
    render();
    $('#reading-views').querySelector('[data-reading-view="' + view + '"]')?.focus();
  });
  const result = paginateRecords(filterReadingRecords(state.records, state), state.page);
  if (state.page !== result.page) resetRecordScroll();
  state.page = result.page;
  renderPagination($('#pagination'), result, page => {
    state.page = page;
    render();
    resetRecordScroll();
    $('#records-scroll').focus({preventScroll:true});
    if (getComputedStyle($('#records-scroll')).overflowY === 'visible') $('#records-scroll').scrollIntoView({block:'start'});
  });
  const area = $('#records');
  area.replaceChildren();
  if (!result.total) {
    area.append(text('div', 'empty-state', state.records.length ? t('没有符合当前筛选条件的记录。') : t('这里还没有记录。点击「添加记录」收藏网页或 PDF。')));
    return;
  }
  // One list, globally ordered by last reading time, regardless of category.
  const rows = text('div', 'record-rows', '');
  for (const book of result.items) rows.append(recordRow(book));
  area.append(rows);
}
function recordRow(book) {
  const row = text('article', 'record-row', '');
  row.dataset.recordId=book.id;
  const isWeb = recordKind(book) === 'web';
  const preview = text('div', 'record-cover' + (isWeb ? ' web-cover' : ''), isWeb ? 'WEB' : 'PDF');
  if (isWeb) {
    renderWebFallback(book, preview);
    const token = renderToken;
    coverObjectUrl(book).then(url => {
      if (!url) {
        if (preview.isConnected && token === renderToken && state.coverStatuses[book.id]?.state === 'ready' && !coverAttempts.has(book.id)) {
          coverAttempts.add(book.id);
          command('recover-cover', {bookId:book.id}).catch(() => {});
        }
        return;
      }
      if (!preview.isConnected || token !== renderToken) { URL.revokeObjectURL(url); return; }
      urls.add(url);
      const img = text('img', '', '');
      img.alt = ''; img.src = url; preview.replaceChildren(img);
    }).catch(() => {});
  } else renderCover(book, preview);
  const description = text('div', 'record-description', '');
  description.append(createEditableTitle(document,book,{
    titleClass:'record-title',
    onSave:async title=>{
      await command('rename-record',{bookId:book.id,title});
      await load();
    },
    onError:error=>{ $('#records-status').textContent=translateError(error); }
  }));
  const category=state.categories.find(item=>item.id===book.shelfId);
  description.append(createRecordMetadata(document,book,state.coverStatuses[book.id],{
    category:category&&categoryDisplayName(category),
    pdfStorageStatus:state.pdfStorageStatuses[book.id],onRetry:retryPdfStorage
  }));
  const status = isWeb ? undefined : state.coverStatuses[book.id];
  if (status?.state === 'permission-required') {
    description.append(text('small', 'cover-info', t('封面尚未授权，点击左侧「授权生成」')));
  } else if (status?.state === 'error') {
    const reason = text('small', 'cover-info cover-error', t('封面失败：{0}',translateError(status.error || t('请重试'))));
    reason.title = translateError(status.error || t('封面生成失败'));
    description.append(reason);
  }
  const right = text('div', 'record-controls', '');
  const categoryMount = text('div', 'inline-category', '');
  const picker = createCategoryPicker(categoryMount, {
    inline:true,
    getCategories: () => state.categories,
    createCategory: async name => {
      const result = await command('create-category', { name });
      if (!state.categories.some(cat => cat.id === result.category.id)) state.categories.push(result.category);
      return result;
    },
    onSelect: async shelfId => {
      more.open=false;
      if (shelfId === book.shelfId) return;
      try { await command('move-book', { bookId: book.id, shelfId }); }
      catch (error) { $('#records-status').textContent = translateError(error); }
    }
  });
  picker.select(book.shelfId);
  categoryPickers.push(picker);
  const actions = text('div', 'row-actions', '');
  const {coverLink,button:open} = createRecordReadActions(document,book,preview,async()=>{
    if(!book.url&&!cloudStoredLocal(book,state.pdfStorageStatuses[book.id])){openRelink(book);return;}
    try { await command('open-record',{bookId:book.id}); }
    catch (error) { $('#records-status').textContent = t('无法打开文件：{0}',translateError(error)); }
  },{pdfStorageStatus:state.pdfStorageStatuses[book.id]});
  const menu = createReadingStatusMenu(document, book, {
    onStatus: async status => {
      await command('set-reading-status', {bookId:book.id, status});
      await load();
    },
    onError: error => { $('#records-status').textContent = translateError(error); }
  });
  const more = createReadingStatusMenu(document,book,{
    categoryMount,
    onRelink:!isWeb&&book.type==='local'?()=>openRelink(book):undefined,
    onRemove: async () => {
      if (!confirm(t('删除「{0}」的阅读记录？这不会删除原网页或 PDF 文件。',book.title))) return;
      await command('remove-book', {bookId:book.id});
      await removeCover(book.id);
      await load();
    },
    onError: error => { $('#records-status').textContent = translateError(error); }
  });
  actions.append(open, menu, more);
  right.append(actions);
  row.append(coverLink, description, right);
  return row;
}
function renderCover(book, target) {
  if(!book.url&&!cloudStoredLocal(book,state.pdfStorageStatuses[book.id]))return;
  const token = renderToken;
  const status = state.coverStatuses[book.id];
  const isCurrent = () => target.isConnected && token === renderToken;
  const showBlob = blobUrl => {
    if (!blobUrl || !isCurrent()) {
      if (blobUrl) URL.revokeObjectURL(blobUrl);
      return;
    }
    urls.add(blobUrl);
    const img = document.createElement('img');
    img.src = blobUrl;
    img.alt = t('PDF 第一页封面');
    target.replaceChildren(img);
  };
  const fallback = () => {
    if (!isCurrent()) return;
    if (shouldRecoverCover(status, { missing: true }) && !coverAttempts.has(book.id)) {
      coverAttempts.add(book.id);
      command('recover-cover', { bookId: book.id }).catch(console.warn);
    }
    if (status?.state === 'rendering') {
      target.append(text('span', 'cover-hint', t('生成中…')));
      return;
    }
    const button = text('button', 'retry-cover',
      status?.state === 'permission-required' ? t('授权生成')
      : status?.state === 'error' ? t('重试封面') : t('生成封面'));
    button.title = translateError(status?.error || t('生成 PDF 第一页封面，可能需要来源网站的访问授权'));
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        if (state.pdfStorageStatuses[book.id]?.status!=='stored' && !await canRenderCover(book.url)) {
          if (book.url.startsWith('file:')) {
            $('#records-status').textContent = t('请在浏览器扩展详情中开启「允许访问文件网址」。');
          } else {
            await coverAuthorization.open();
          }
          return;
        }
        button.textContent = t('生成中…');
        await command('generate-cover', { bookId: book.id });
      } catch (error) {
        $('#records-status').textContent = translateError(error);
      } finally {
        button.disabled = false;
        if (button.isConnected) button.textContent = t('重试封面');
      }
    });
    target.append(button);

  };
  coverObjectUrl(book).then(blobUrl => {
    if (blobUrl) {
      showBlob(blobUrl);
      if(isCurrent()&&status?.state==='ready'&&shouldRecoverCover(status,{missingPageCount:missingCoverPageCount(book,status)})&&!coverAttempts.has(book.id)){
        coverAttempts.add(book.id);
        command('recover-cover',{bookId:book.id,missing:false}).catch(console.warn);
      }
    } else fallback();
  }).catch(() => fallback());
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (recordChanges(changes) || recordListDataChanged(changes.shelves) || recordListDataChanged(changes.coverStatuses) || pdfStorageUiChanged(changes[PDF_STORAGE_KEY]) || recordListDataChanged(changes.swordlabAccountCredential))) load().catch(console.error);
});
load().catch(console.error);

command('refresh-native-progress').catch(()=>{});
window.addEventListener('focus',()=>command('refresh-native-progress').catch(()=>{}));

// Consume the Account return route, including when reusing an existing tab.
function handleAccountReturn(){
  const hash=window.location.hash;
  if(hash==='#settings'){$('#open-settings').click();return;}
  if(hash!=='#records'&&hash!=='#signed-in')return;
  show('records');
  if(hash==='#signed-in')addToast.success(t('登录成功'));
  window.history.replaceState(null,'',window.location.pathname+window.location.search);
}
window.addEventListener('hashchange',handleAccountReturn);
handleAccountReturn();
