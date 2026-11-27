import { installAbout } from './about.mjs';
import { createEditableTitle } from './rename-ui.mjs';
import { filterReadingRecords } from './reading-status.mjs';
import { renderReadingViews, createReadingStatusLabel, createReadingStatusMenu, installReadingMenuDismiss, createMenuSafeRender } from './reading-status-ui.mjs';
import { renderWebFallback } from './web-covers.mjs';
import { describeRecordUrl, deriveRecordTitle, findTrackedRecord, recordKind, recordLabel } from './core.mjs';
import { createOptionPicker } from './categories.mjs';
import { resolveAddTarget, buildAddAction, NEW_CATEGORY } from './popup-add.mjs';
import { coverObjectUrl, requestCoverPermission } from './covers.mjs';
import { shouldRecoverCover } from './cover-state.mjs';

const $ = selector => document.querySelector(selector);
installAbout();
installReadingMenuDismiss(document);
const categoryOptions = shelves => [...(shelves.length ? shelves : [{id:'reading',name:'未分类'}]),{id:NEW_CATEGORY,name:'＋ 新建类别'}];
const picker = createOptionPicker($('#add-category-picker'), {
  options: categoryOptions([]),
  onSelect() { renderAdd(); if (picker.value === NEW_CATEGORY) $('#new-category-name').focus(); }
});
$('#add-category-picker .category-trigger').setAttribute('aria-label','选择类别');
let activeTab;
let mode = 'current';
let currentKind;
let linkKind;
let fileAllowed = false;
let busy = false;
let loadVersion = 0;
let previewVersion = 0;
let previewUrl;
let currentIdentity;
let existingIdentity;
function targetDescriptor() {
  return resolveAddTarget({mode,tab:activeTab,url:$('#online-url').value,currentKind,linkKind});
}
function renderAdd() {
  const current = mode === 'current';
  const target = targetDescriptor();
  const existing = target && findTrackedRecord(records,target.url);
  const display = existing || target;
  const creating = picker.value === NEW_CATEGORY;
  const fileBlocked = Boolean(target?.url.startsWith('file:') && !fileAllowed);
  $('#current-file').hidden = !current;
  $('#link-fields').hidden = current;
  $('#online-url').disabled = current || busy;
  $('#online-url').required = !current;
  $('#link-kind').disabled = current || busy;
  $('#link-kind').value = linkKind || describeRecordUrl($('#online-url').value)?.kind || 'web';
  $('#new-category-name').hidden = !creating;
  $('#new-category-name').disabled = !creating || busy;
  $('#new-category-name').required = creating;
  $('#file-hint').hidden = !current || !fileBlocked;
  $('#add-mode-toggle').textContent = current ? '添加其他链接' : '返回当前页面';
  $('#add-mode-toggle').classList.toggle('is-return',!current);
  $('#add-mode-toggle').disabled = busy;
  $('#add-category-picker .category-trigger').disabled = busy;
  const button = $('#add-current');
  button.classList.toggle('is-saved',Boolean(existing && !creating));
  button.disabled = busy || fileBlocked || (!target && !(current && creating)) ||
    (creating && !$('#new-category-name').value.trim()) || Boolean(existing && !creating);
  button.textContent = busy ? '正在添加…' : existing && !creating ? '已添加' :
    creating && !target ? '新建类别' : current ? '添加当前记录' : '添加链接';
  if (!current) return;
  const title = existing?.title || (target ? deriveRecordTitle(activeTab,target) : '当前页面不支持收藏');
  $('#current-title').textContent = title;
  $('#current-title').title = title;
  $('#current-source').textContent = display
    ? (display.url.startsWith('file:') ? '本地文件' : new URL(display.url).hostname)
    : '可添加其他链接';
  const kind = $('#current-kind');
  kind.hidden = !display;
  kind.value = display?.url.startsWith('file:') ? 'local' : display ? recordKind(display) : 'web';
  kind.disabled = busy || Boolean(existing) || Boolean(display?.url.startsWith('file:'));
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
function date(time) { return new Date(time).toLocaleDateString('zh-CN'); }
function message(value) { $('#add-status').textContent = value; }
async function command(type, params = {}) {
  const response = await chrome.runtime.sendMessage({ namespace: 'weblibrary', type, ...params });
  if (!response?.ok) throw new Error(response?.error || '操作失败');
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
  const [tabs,data,allowed] = await Promise.all([
    chrome.tabs.query({active:true,currentWindow:true}),
    chrome.storage.local.get(['books','shelves','coverStatuses']),
    chrome.extension.isAllowedFileSchemeAccess()
  ]);
  if (version !== loadVersion) return;
  const [tab] = tabs;
  activeTab = tab;
  const identity = tab?.id + ':' + tab?.url;
  if (identity !== currentIdentity) {
    currentIdentity = identity;
    currentKind = undefined;
  }
  fileAllowed = allowed;
  coverStatuses = data.coverStatuses || {};
  records = (data.books || []).filter(book=>book.tracked === true);
  picker.refresh(categoryOptions(data.shelves || []));
  const existing = findTrackedRecord(records,tab?.url);
  if (mode === 'current' && existing && existingIdentity !== existing.id && !busy) picker.select(existing.shelfId);
  existingIdentity = existing?.id;
  renderAdd();
  showRecords();
}
function coverFor(book, target) {
  coverObjectUrl(book).then(url => {
    if (!target.isConnected) { if (url) URL.revokeObjectURL(url); return; }
    if (!url) {
      if (shouldRecoverCover(coverStatuses[book.id], { missing: true }) && !coverAttempts.has(book.id)) {
        coverAttempts.add(book.id);
        command('recover-cover', { bookId: book.id }).catch(console.warn);
      }
      return;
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
  $('#record-count').textContent = books.length + ' 条';
  usedCoverUrls.forEach(url => URL.revokeObjectURL(url));
  usedCoverUrls.clear();
  const list = $('#recent-records');
  list.replaceChildren();
  if (!books.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = records.length ? '没有符合当前阅读状态的记录。' : '还没有记录。在「添加记录」中收藏网页或 PDF。';
    list.append(empty);
    return;
  }
  for (const book of books) {
    const row = document.createElement('div');
    row.className = 'compact-row';
    row.title = '继续阅读';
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
        node.textContent=error.message;
      }
    });
    const detail = document.createElement('small');
    const coverStatus = recordKind(book) === 'pdf' ? coverStatuses[book.id] : undefined;
    const coverLabel = coverStatus?.state === 'rendering' ? ' · 封面生成中'
      : coverStatus?.state === 'permission-required' ? ' · 封面待授权'
      : coverStatus?.state === 'error' ? ' · 封面失败' : '';
    detail.textContent = `${recordLabel(book)} · ${date(book.lastOpenedAt)}${coverLabel}`;
    body.append(title, detail, createReadingStatusLabel(document, book));
    const arrow = document.createElement('button');
    arrow.type='button';
    arrow.textContent = '↗';
    arrow.className = 'arrow-light compact-open';
    arrow.setAttribute('aria-label','打开记录：'+book.title);
    row.append(cover, body, arrow);
    row.addEventListener('click',event=>{
      if(event.target.closest('.title-edit-button,.inline-title-input'))return;
      chrome.tabs.create({url:book.url});
    });
    if (recordKind(book) === 'web') renderWebFallback(book, cover);
    coverFor(book, cover);
    const wrapper = document.createElement('div');
    wrapper.className = 'compact-record';
    const menu = createReadingStatusMenu(document, book, {
      onStatus: async status => {
        await command('set-reading-status', {bookId:book.id, status});
        await load();
      },
      onError: error => {
        const node = $('#reading-status-error');
        node.hidden = false;
        node.textContent = error.message;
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
  // Commit first in the user gesture: optional permission prompts can close the popup.
  const enrollment = command(action.type,action.params);
  let permission;
  try { permission = target ? requestCoverPermission(target.url).catch(()=>false) : Promise.resolve(false); }
  catch { permission = Promise.resolve(false); }
  try {
    const result = await enrollment;
    if (result.category) {
      const {shelves=[]} = await chrome.storage.local.get('shelves');
      picker.refresh(categoryOptions(shelves));
      picker.select(result.category.id);
      $('#new-category-name').value = '';
    }
    message(result.book ? result.added ? '已添加到我的记录' : result.category ? '已移至新类别' : '该记录已存在' : '类别已创建');
    await load();
    if (await permission && result.book) command('generate-cover',{bookId:result.book.id}).catch(console.warn);
  } catch (error) { message(error.message); }
  finally { busy = false; renderAdd(); }
}
$('#add-mode-toggle').addEventListener('click',()=>{
  mode = mode === 'current' ? 'link' : 'current';
  message('');
  if (mode === 'current') {
    const existing = findTrackedRecord(records,activeTab?.url);
    if (existing && picker.value !== NEW_CATEGORY) picker.select(existing.shelfId);
  }
  renderAdd();
  if (mode === 'link') $('#online-url').focus();
});
$('#current-kind').addEventListener('change',()=>{ currentKind=$('#current-kind').value; message(''); renderAdd(); });
$('#link-kind').addEventListener('change',()=>{ linkKind=$('#link-kind').value; message(''); renderAdd(); });
$('#online-url').addEventListener('input',()=>{ message(''); renderAdd(); });
$('#new-category-name').addEventListener('input',()=>{ message(''); renderAdd(); });
$('#add-form').addEventListener('submit',event=>{
  event.preventDefault();
  add().catch(error=>message(error.message));
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.books || changes.shelves || changes.coverStatuses)) load().catch(console.error);
});
load().catch(error => { message(error.message); });
