import {createLibraryGuide} from './onboarding-entry.mjs';
import {readReadingActivity,isActivityKey} from './reading-activity.mjs';
import {installReadingActivity,configureReadingActivityTab} from './reading-activity-ui.mjs';
import {recentReadingAt,renderRecentReading} from './recent-reading.mjs';
import {installCategoryShelves} from './category-shelves.mjs';
import {createPageLibrary,createViewRefresh} from './page-library.mjs';
import {installCrxUpdateUI,showUpdateSuccess} from './crx-update-ui.mjs';
import {createRecordStore,createLibrarySnapshotReader,recordChanges} from './record-store.mjs';
import {cloudStoredLocal} from './core.mjs';
import {readPdfStorageStatuses,retryPdfStorage,pdfStorageUiChanged,recordListDataChanged,updatePdfCloudIcons} from './pdf-storage-ui.mjs';
import {PDF_STORAGE_KEY} from './cloud-pdf-storage.mjs';

import {installSettingsNavigation,openSettingsRoute} from './settings-navigation.mjs';
import {initTheme} from './theme.mjs';
import {installLibraryConsent} from './cloud-consent-ui.mjs';
import {installAccountEntry} from './account-entry.mjs';
import { createToast } from './toast.mjs';
import { initLocale, t, translateError, categoryDisplayName } from './i18n.mjs';
import { installCoverAuthorization } from './cover-authorization.mjs';
import { createCategoryManager } from './category-manager-ui.mjs';
import { categoryCounts } from './category-management.mjs';
import { installAbout, installSettings } from './about.mjs';
import { createEditableTitle } from './rename-ui.mjs';
import { paginateRecords, renderPagination } from './record-pagination.mjs';
import {installRecordView,CARD_PAGE_SIZE} from './record-card.mjs';
import { filterReadingRecords } from './reading-status.mjs';
import {createRecordReadActions} from './record-actions.mjs';
import {createLibraryRecordSource,createLibraryReadingGroup,createLibrarySourceAddress,createRecordEmptyState,recordIcon} from './record-presentation.mjs';
import { renderReadingViews, createReadingStatusLabel, createReadingStatusMenu, installReadingMenuDismiss, createMenuSafeRender } from './reading-status-ui.mjs';
import { renderWebFallback } from './web-covers.mjs';
import { recordKind } from './core.mjs';
import { shouldRecoverCover, missingCoverPageCount, cloudCoverPresentation } from './cover-state.mjs';
import { createCategoryPicker, createOptionPicker } from './categories.mjs';
import {
  coverObjectUrl,
  canRenderCover
} from './covers.mjs';

const $ = selector => document.querySelector(selector);
const [pageLibrary,theme,language]=await Promise.all([createPageLibrary(),initTheme(),initLocale()]);
const libraryApi=pageLibrary.api;
const librarySnapshot=createLibrarySnapshotReader(createRecordStore(libraryApi.storage.local));
const retryScopedPdfStorage=id=>retryPdfStorage(id,libraryApi);
installAccountEntry();
const addToast = createToast(document);
$('#open-settings').addEventListener('click', () => show('settings'));
const settingsPage = installSettings(document, language, pageLibrary.send, {storageEvents:libraryApi.storage.onChanged,inline:true,theme});
const settingsNavigation = installSettingsNavigation(document);
let recordsScrollTop=0,settingsReturn=pageLibrary.signedIn?'activity':'records';
$('#activity-settings').addEventListener('click',()=>$('#open-settings').click());
$('#activity-about').addEventListener('click',()=>$('#open-about').click());
$('#activity-theme').addEventListener('click',()=>{
  theme.select(document.documentElement.dataset.theme==='dark'?'light':'dark').catch(error=>addToast.error(translateError(error)));
});
$('#exit-settings').addEventListener('click',event=>{
  if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey||event.button!==0)return;
  event.preventDefault();
  show(settingsReturn);
  $(settingsReturn==='activity'?'#activity-settings':'#open-settings').focus({preventScroll:true});
});
const guide=createLibraryGuide({signedIn:pageLibrary.signedIn,canShow:()=>state.view!=='settings'&&!!$('#view-records')});
const onGuide=()=>guide.replay().catch(console.error);
installAbout(document, chrome.runtime.getManifest(),{onGuide});
installCrxUpdateUI();
installLibraryConsent(document,libraryApi);
const coverAuthorization = installCoverAuthorization();

installReadingMenuDismiss(document);
const state = {
  view: null, recentOrder: false, readingView: 'all', page: 1, category: 'all', source: 'all', search: '',
  categories: [], records: [], coverStatuses: {}, pdfStorageStatuses: {}
};
const activityAvailable=configureReadingActivityTab($('[data-view=activity]'),pageLibrary.signedIn);
const updateShelves=activityAvailable?installCategoryShelves($('#activity-shelves')):null;
const activityView=activityAvailable?installReadingActivity($('#view-activity'),{
  async loadSummary(period,now){
    const value=await readReadingActivity(libraryApi.storage.local,period,now);
    await pageLibrary.assertActive();
    return value;
  },
  onCloudChange(status){
    const sync=$('#activity-sync');
    sync.hidden=false;
    sync.querySelector('span').textContent=t(status==='synced'?'已同步':'待同步');
    sync.querySelector('.sync-check').style.display=status==='synced'?'':'none';
  }
}):null;
const recordView=installRecordView($('#record-view-switch'),window.localStorage,()=>{
  state.page=1;
  resetRecordScroll();
  refreshPage();
});
const detailsDialog=$('#record-details-dialog');
detailsDialog.querySelector('button').addEventListener('click',()=>detailsDialog.close());
detailsDialog.addEventListener('close',()=>$('#record-details-content').replaceChildren());
const urls = new Set();
const categoryPickers = [];
const coverAttempts = new Set();
let renderToken = 0;
let loadVersion=0,loaded=false,metadataDirty=true;
let pageResult=null;
const totalBooks=()=>pageResult?.readingCounts.all??state.records.length;
const shelfCounts=()=>pageResult?new Map(Object.entries(pageResult.categoryCounts)):categoryCounts(state.records);

function text(tag, className, content) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = content;
  return element;
}
async function command(type, params = {}) {
  const response = await pageLibrary.send({ namespace: 'weblibrary', type, ...params });
  if (!response?.ok) throw new Error(response?.error || t('操作失败'));
  return response;
}
function resetRecordScroll() { $('#records-scroll').scrollTop = 0; }
const openingHomeBooks=new Set();
function renderHome(){
  const options={
    onGuide,opening:openingHomeBooks,
    coverArt:new Map(),
    coverStatuses:state.coverStatuses,
    loadCover:book=>coverObjectUrl(book,{cache:pageLibrary.cache,cacheIdentity:pageLibrary.cacheIdentity(book.id)}),
    onOpen:book=>command('open-record',{bookId:book.id}),
    onError:message=>addToast.error(message)
  };
  renderRecentReading($('#activity-recent'),state.records,options);
  updateShelves(state.categories,state.records,options);
  void activityView.refresh(state.records);
}
function show(view,replay=false) {
  if(view==='activity'&&!activityAvailable)return;
  const enteringSettings=view==='settings'&&state.view!=='settings';
  const previousView=state.view;
  if (previousView==='records'&&view!=='records') recordsScrollTop=$('#records-scroll').scrollTop;
  state.view = view;
  document.body.classList.toggle('reading-home',view==='activity');
  document.title=t(view==='activity'?'Orna · 阅读足迹':'Orna · 我的记录');
  document.querySelectorAll('.top-tab').forEach(button => {
    const active = button.dataset.view === view;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
  });
  $('#view-records').hidden = view !== 'records';
  $('#view-activity').hidden = view !== 'activity';
  if(view==='activity'){
    void command('refresh-reading-activity').catch(()=>{});
  }
  $('#view-settings').hidden = view !== 'settings';
  $('.library-tabs').hidden = view === 'settings';
  $('#settings-nav').hidden = view !== 'settings';
  $('#exit-settings').hidden = view !== 'settings';
  $('.library-about-entry').hidden = view === 'settings';
  if(previousView!==view){
    loaded=false;
    ++loadVersion;
    if(view!=='settings')refresh();
  }
  if(enteringSettings){
    settingsReturn=previousView||settingsReturn;
    $('#exit-settings').href=settingsReturn==='activity'?'library.html':'library.html#records';
    $('#exit-settings span').textContent=t(settingsReturn==='activity'?'阅读足迹':'我的记录');
    settingsNavigation.reset();
  }
  $('#open-settings').setAttribute('aria-pressed',String(view==='settings'));
  if (view !== 'settings' && settingsPage.open) settingsPage.close();
  const hash=view==='settings'?'#settings':view==='records'&&(activityAvailable||window.location.hash==='#records')?'#records':'';
  if(window.location.hash!==hash)window.history.replaceState(null,'',window.location.pathname+window.location.search+hash);
  if(replay)onGuide();
  else if(view!=='settings')guide.visit().catch(console.error);
}
document.querySelectorAll('.top-tab').forEach(button => button.addEventListener('click', () => {
  if(button.dataset.view===state.view)return;
  if(button.dataset.view==='records')state.recentOrder=false;
  show(button.dataset.view);
}));
$('#activity-all').addEventListener('click',()=>{
  Object.assign(state,{recentOrder:true,readingView:'all',page:1,category:'all',source:'all',search:''});
  categoryFilter.select('all');
  sourcePicker.select('all');
  $('#search').value='';
  recordsScrollTop=0;
  show('records');
});
const categoryFilter = createOptionPicker($('#category-filter'), {
  options: [{id:'all', name:t('全部类别')}],
  footerAction: {label:t('管理类别'), onClick:()=>categoryManager.open($('#category-filter .category-trigger'))},
  onSelect(category) {
    if (state.category !== category) { state.page = 1; state.source = 'all'; sourcePicker.select('all'); resetRecordScroll(); }
    state.category = category;
    refreshPage();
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
    refreshPage();
  }
});

const categoryManager = createCategoryManager(document,{
  getData:()=>({categories:state.categories,counts:shelfCounts(),total:totalBooks()}),
  onCreate:async name=>{ await command('create-category',{name}); await load(); },
  onRename:async (shelfId,name)=>{ await command('rename-category',{shelfId,name}); await load(); },
  onDelete:async shelfId=>{ await command('delete-category',{shelfId}); await load(); }
});

// Activity and its special “View all” ranking need the full reading history.
// Ordinary records use only the requested page, even on a storage event.
const extras=['shelves','coverStatuses','ornaCloudProgressV1'];
function refresh(){void load().catch(console.error);}
function refreshPage(){
  if(state.recentOrder&&loaded){render();return;}
  void load(false,true).catch(console.error);
}
async function load(full=true,navigation=false){
  if(full)metadataDirty=true;
  const version=++loadVersion;
  if(state.view==='settings')return;
  const indexed=state.view==='records'&&!state.recentOrder;
  const {category,source,readingView,search,page}=state;
  const pageSize=recordView.value==='grid'?CARD_PAGE_SIZE:undefined;
  const storage=libraryApi.storage.local;
  const readMetadata=!indexed||metadataDirty;
  const [result,data,pdfStatuses]=await Promise.all([
    indexed?storage.queryPage({category,source,readingView,search,page,pageSize}):null,
    indexed?(readMetadata?storage.get(extras.slice(1)):null):librarySnapshot.read(extras,{full}),
    readMetadata?readPdfStorageStatuses(libraryApi):state.pdfStorageStatuses
  ]);
  await pageLibrary.assertActive();
  if(version!==loadVersion)return;
  metadataDirty=false;
  const nextRecords=result?result.items:data.books;
  const shelves=result?result.shelves:data.shelves;
  const nextCategories=shelves?.length?shelves:[{id:'reading',name:'未分类'}];
  const nextCovers=data?data.coverStatuses||{}:state.coverStatuses,nextPdf=pdfStatuses||{};
  const nextMode=data?data.ornaCloudProgressV1?.mode:state.cloudMode;
  const previousPdf=state.pdfStorageStatuses;
  const same=(a,b)=>a===b||JSON.stringify(a)===JSON.stringify(b);
  const pathlessChanged=nextRecords.some(b=>!b.url&&cloudStoredLocal(b,nextPdf[b.id])!==cloudStoredLocal(b,previousPdf[b.id]));
  const iconsOnly=!navigation&&loaded&&
    same(result?.readingCounts,pageResult?.readingCounts)&&same(result?.categoryCounts,pageResult?.categoryCounts)&&
    result?.page===pageResult?.page&&result?.total===pageResult?.total&&
    state.records.length===nextRecords.length&&state.records.every((book,i)=>same(book,nextRecords[i]))&&same(state.categories,nextCategories)&&same(state.coverStatuses,nextCovers)&&state.cloudMode===nextMode&&!pathlessChanged;
  if(iconsOnly){
    state.pdfStorageStatuses=nextPdf;
    updatePdfCloudIcons(document,nextRecords,nextPdf,previousPdf,t,retryScopedPdfStorage);
    return;
  }
  const entering=!loaded;
  loaded=true;
  pageResult=result;
  state.records=nextRecords;
  state.categories=nextCategories;
  state.coverStatuses=nextCovers;
  state.cloudMode=nextMode;
  state.pdfStorageStatuses=pdfStatuses||{};
  categoryManager.refresh();
  if(state.view==='activity')renderHome();
  else if(state.view==='records'){
    render();
    if(entering)$('#records-scroll').scrollTop=recordsScrollTop;
  }
}
$('#search').addEventListener('input', () => { state.search = $('#search').value.toLocaleLowerCase(); state.page = 1; resetRecordScroll(); refreshPage(); });

function renderFilters() {
  const counts = shelfCounts();
  const options = [{id:'all', name:t('全部类别'),count:totalBooks()}, ...state.categories.map(c=>({...c,name:categoryDisplayName(c),count:counts.get(c.id)||0}))];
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
  const restoreFocus=document.activeElement?.dataset.readingView;
  renderReadingViews($('#reading-views'), state.records, state.readingView, view => {
    if (state.readingView !== view) { state.page = 1; resetRecordScroll(); }
    state.readingView = view;
    refreshPage();
  },pageResult?.readingCounts);
  if(restoreFocus)$('#reading-views [aria-pressed="true"]')?.focus({preventScroll:true});
  const grid=recordView.value==='grid';
  const result = pageResult??paginateRecords(filterReadingRecords(state.records, state), state.page,grid?CARD_PAGE_SIZE:undefined,state.recentOrder?recentReadingAt:undefined);
  if (state.page !== result.page) resetRecordScroll();
  state.page = result.page;
  renderPagination($('#pagination'), result, page => {
    state.page = page;
    refreshPage();
    resetRecordScroll();
    $('#records-scroll').focus({preventScroll:true});
    if (getComputedStyle($('#records-scroll')).overflowY === 'visible') $('#records-scroll').scrollIntoView({block:'start'});
  });
  const area = $('#records');
  area.replaceChildren();
  if (!result.total) {
    area.append(createRecordEmptyState(document,{hasRecords:totalBooks()>0,onGuide}));
    return;
  }
  // Both layouts share the same globally ordered collection.
  const rows = text('div', grid?'record-grid':'record-rows', '');
  for (const book of result.items) rows.append(recordRow(book,grid));
  area.append(rows);
}
function recordRow(book,grid=false) {
  const row = text('article', grid?'record-card':'record-row', '');
  row.dataset.recordId=book.id;
  const isWeb = recordKind(book) === 'web';
  const preview = text('div', 'record-cover' + (isWeb ? ' web-cover' : ''), isWeb ? 'WEB' : 'PDF');
  if (isWeb) {
    renderWebFallback(book, preview);
    const token = renderToken;
    coverObjectUrl(book,{cache:pageLibrary.cache,cacheIdentity:pageLibrary.cacheIdentity(book.id)}).then(url => {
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
  const {coverLink,button:open,open:openRecord} = createRecordReadActions(document,book,preview,async()=>{
    try { await command('open-record',{bookId:book.id}); }
    catch (error) { $('#records-status').textContent = t('无法打开文件：{0}',translateError(error)); }
  },{compact:grid});
  const description = text('div', 'record-name', '');
  const title=createEditableTitle(document,book,{
    onOpen:openRecord,
    titleClass:'record-title',
    onSave:async title=>{
      await command('rename-record',{bookId:book.id,title});
      await load();
    },
    onError:error=>{ $('#records-status').textContent=translateError(error); }
  });
  description.append(title);
  const metadataOptions={
    pdfStorageStatus:state.pdfStorageStatuses[book.id],onRetry:retryScopedPdfStorage,
    onCopySuccess:()=>addToast.success(t('已复制')),
    onCopyError:()=>addToast.error(t('复制失败，请在详细信息中手动复制'))
  };
  const source=createLibraryRecordSource(document,book,metadataOptions);
  const status = isWeb ? undefined : state.coverStatuses[book.id];
  // Keep cover recovery information, including on narrow layouts.
  if (!cloudCoverPresentation(book,status,state.cloudMode)&&status?.state === 'permission-required') {
    preview.title=t('封面尚未授权，点击左侧「授权生成」');
  } else if (!cloudCoverPresentation(book,status,state.cloudMode)&&status?.state === 'error') {
    preview.title=t('封面失败：{0}',translateError(status.error || t('请重试')));
  }
  const categoryMount = text('div', 'record-category-line', '');
  const moveBook=async shelfId=>{
    if(shelfId===book.shelfId)return;
    try {await command('move-book',{bookId:book.id,shelfId});await load();}
    catch(error){$('#records-status').textContent=translateError(error);}
  };
  const picker=createCategoryPicker(categoryMount,{
    recordIcon:recordIcon(document,'folder'),
    getCategories:()=>state.categories,
    createCategory:async name=>{
      const result=await command('create-category',{name});
      if(!state.categories.some(cat=>cat.id===result.category.id))state.categories.push(result.category);
      return result;
    },
    onSelect:moveBook
  });
  picker.select(book.shelfId);
  categoryPickers.push(picker);
  description.append(categoryMount);
  const onStatus=async status=>{
    await command('set-reading-status',{bookId:book.id,status});await load();
  };
  const onError=error=>{$('#records-status').textContent=translateError(error);};
  const menu=createReadingStatusMenu(document,book,{onStatus,onError});
  const reading=createLibraryReadingGroup(document,book,state.coverStatuses[book.id],{statusMenu:menu});
  const showDetails=()=>{
    $('#record-details-name').textContent=book.title;
    const details=text('div','record-detail-fields','');
    const field=(label,value)=>{
      const group=text('div','record-detail-field','');
      group.append(text('span','record-detail-label',t(label)),value);details.append(group);
    };
    const categories=document.createElement('select');
    categories.className='orna-select';
    // Keep long category names from pushing the arrow out of a narrow dialog.
    // The full label remains available in the open menu.
    if('HTMLSelectedContentElement' in window){
      const button=document.createElement('button');
      button.type='button';
      button.append(document.createElement('selectedcontent'));
      categories.append(button);
    }
    categories.setAttribute('aria-label',t('移动到类别'));
    for(const category of state.categories){
      const option=text('option','',categoryDisplayName(category));option.value=category.id;categories.append(option);
    }
    categories.value=book.shelfId;
    categories.addEventListener('change',()=>moveBook(categories.value));
    field('类别',categories);
    field('阅读状态',createReadingStatusLabel(document,book));
    if(!isWeb)field('阅读进度',createLibraryReadingGroup(document,book,state.coverStatuses[book.id]));
    field(book.type==='local'?'文件网址':'URL',createLibrarySourceAddress(document,book,{...metadataOptions,full:true}));
    if(isWeb)field('上次打开',reading.querySelector('.record-last-opened').cloneNode(true));
    $('#record-details-content').replaceChildren(details);
    detailsDialog.showModal();
  };
  const more=createReadingStatusMenu(document,book,{
    combined:true,vertical:true,
    onMoveCategory:()=>{
      const trigger=categoryMount.querySelector('.category-trigger');
      // Open after the originating menu click has finished bubbling.
      setTimeout(()=>{if(trigger.isConnected){if(trigger.getAttribute('aria-expanded')!=='true')trigger.click();trigger.focus({preventScroll:true});}},0);
    },
    onDetails:showDetails,
    onCopy:book.url?()=>source.querySelector('.record-copy').click():undefined,
    onRemove:async()=>{
      if(!confirm(t('删除「{0}」的阅读记录？这不会删除原网页或 PDF 文件。',book.title)))return;
      await command('remove-book',{bookId:book.id});
      await pageLibrary.cache.removeCover(book.id);
      await load();
    },onError
  });
  const actions=text('div','record-actions','');
  actions.append(open,more);
  row.append(coverLink,description,source,reading,actions);
  return row;
}

function renderCover(book, target) {
  const status = state.coverStatuses[book.id];
  const cloudCover=cloudCoverPresentation(book,status,state.cloudMode);
  if(!book.url&&!cloudStoredLocal(book,state.pdfStorageStatuses[book.id])&&!cloudCover)return;
  const token = renderToken;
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
    if ((cloudCover||shouldRecoverCover(status, { missing: true })) && !coverAttempts.has(book.id)) {
      coverAttempts.add(book.id);
      command('recover-cover', { bookId: book.id }).catch(console.warn);
    }
    if(cloudCover){
      if(cloudCover==='download-error'){
        const retry=text('button','retry-cover',t('重试下载'));
        retry.title=t('云端封面下载失败');
        retry.addEventListener('click',async()=>{
          retry.disabled=true;
          try{await command('generate-cover',{bookId:book.id});}
          catch(error){$('#records-status').textContent=translateError(error);}
          finally{if(retry.isConnected)retry.disabled=false;}
        });
        target.append(retry);
      }else target.append(text('span','cover-hint',t('下载中…')));
      return;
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
  coverObjectUrl(book,{cache:pageLibrary.cache,cacheIdentity:pageLibrary.cacheIdentity(book.id)}).then(blobUrl => {
    if (blobUrl) {
      showBlob(blobUrl);
      if(isCurrent()&&status?.state==='ready'&&shouldRecoverCover(status,{missingPageCount:missingCoverPageCount(book,status)})&&!coverAttempts.has(book.id)){
        coverAttempts.add(book.id);
        command('recover-cover',{bookId:book.id,missing:false}).catch(console.warn);
      }
    } else fallback();
  }).catch(() => fallback());
}
const refreshView=createViewRefresh(full=>load(full).catch(console.error));
libraryApi.storage.onChanged.addListener((changes, area) => {
  if(area!=='local')return;
  if(state.view==='activity'&&(changes.libraryReset||Object.keys(changes).some(isActivityKey)))void activityView.refresh();
  if(changes.libraryReset){refreshView(changes);return;}
  if(changes.coverStatuses||changes.ornaCloudProgressV1||changes[PDF_STORAGE_KEY])metadataDirty=true;
  librarySnapshot.invalidate(changes);
  if (recordChanges(changes) || recordListDataChanged(changes.shelves) || recordListDataChanged(changes.coverStatuses) || (changes.ornaCloudProgressV1&&changes.ornaCloudProgressV1.oldValue?.mode!==changes.ornaCloudProgressV1.newValue?.mode) || pdfStorageUiChanged(changes[PDF_STORAGE_KEY]) || recordListDataChanged(changes.swordlabAccountCredential)) refreshView(changes);
});
command('refresh-cloud-progress').catch(()=>{});
window.addEventListener('focus',()=>{
  void command('refresh-cloud-progress').catch(()=>{});
  if(state.view==='activity'){
    if(loaded)renderHome();
    void command('refresh-reading-activity').catch(()=>{});
  }
});

// Consume the Account return route, including when reusing an existing tab.
function handleAccountReturn(){
  const hash=window.location.hash;
  if(openSettingsRoute(hash,()=>$('#open-settings').click(),settingsNavigation)){
    if(hash==='#settings-update-success'){
      const url=new URL(window.location.href);url.searchParams.delete('updated');url.hash='settings-update';
      window.history.replaceState(null,'',url.href);
      void showUpdateSuccess(chrome,addToast.success);
    }
    return;
  }
  show(activityAvailable&&hash!=='#records'?'activity':'records',hash==='#onboarding');
  if(hash==='#signed-in')addToast.success(t('登录成功'));
}
window.addEventListener('hashchange',handleAccountReturn);
handleAccountReturn();
