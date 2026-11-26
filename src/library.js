import { filterReadingRecords } from './reading-status.mjs';
import { renderReadingViews, createReadingStatusLabel, createReadingStatusMenu, installReadingMenuDismiss, createMenuSafeRender } from './reading-status-ui.mjs';
import { renderWebFallback } from './web-covers.mjs';
import { describeRecordUrl, deriveRecordTitle, findTrackedRecord, recordKind, recordLabel } from './core.mjs';
import { BACKUP_MAX_BYTES, inspectBackup } from './backup.mjs';
import { shouldRecoverCover } from './cover-state.mjs';
import { createCategoryPicker, createOptionPicker } from './categories.mjs';
import {
  coverObjectUrl,
  removeCover, requestCoverPermission
} from './covers.mjs';

const $ = selector => document.querySelector(selector);
installReadingMenuDismiss(document);
const state = {
  view: 'records', readingView: 'all', category: 'all', source: 'all', search: '',
  categories: [], records: [], knownPdfTabs: [], coverStatuses: {}
};
const urls = new Set();
const categoryPickers = [];
const coverAttempts = new Set();
let renderToken = 0;
const addPicker = createCategoryPicker($('#add-category-picker'), {
  getCategories: () => [{ id: 'reading', name: '未分类' }],
  createCategory: name => command('create-category', { name })
});

function text(tag, className, content) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = content;
  return element;
}
function date(time) { return new Date(time).toLocaleDateString('zh-CN'); }
function duration(seconds = 0) {
  const mins = Math.floor(seconds / 60);
  return mins >= 60 ? `${Math.floor(mins / 60)} 小时 ${mins % 60} 分钟` : `${mins} 分钟`;
}
async function command(type, params = {}) {
  const response = await chrome.runtime.sendMessage({ namespace: 'weblibrary', type, ...params });
  if (!response?.ok) throw new Error(response?.error || '操作失败');
  return response;
}
function show(view) {
  state.view = view;
  document.querySelectorAll('.top-tab').forEach(button => {
    const active = button.dataset.view === view;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
  });
  $('#view-add').hidden = view !== 'add';
  $('#view-records').hidden = view !== 'records';
  if (view === 'add') findOpenedPdfs().catch(console.error);
}
document.querySelectorAll('.top-tab').forEach(button => button.addEventListener('click', () => show(button.dataset.view)));
const sourcePicker = createOptionPicker($('#source-filter'), {
  options: [
    { id: 'all', name: '全部类型' },
    { id: 'web', name: '网页' },
    { id: 'local', name: '本地 PDF' },
    { id: 'online', name: '在线 PDF' }
  ],
  onSelect(source) {
    state.source = source;
    render();
  }
});

async function load() {
  const data = await chrome.storage.local.get(['books', 'shelves', 'coverStatuses']);
  state.records = (data.books || []).filter(book => book.tracked === true);
  state.categories = data.shelves || [{ id: 'reading', name: '未分类' }];
  state.coverStatuses = data.coverStatuses || {};
  addPicker.refresh(state.categories);
  render();
}
async function findOpenedPdfs() {
  const tabs = await chrome.tabs.query({});
  state.knownPdfTabs = tabs.filter(tab => describeRecordUrl(tab.url) && !findTrackedRecord(state.records, tab.url));
  const target = $('#opened-pdfs');
  target.replaceChildren();
  if (!state.knownPdfTabs.length) {
    target.append(text('p', 'empty', '尚未找到未添加的网页或 PDF。'));
    return;
  }
  for (const tab of state.knownPdfTabs) {
    const row = text('div', 'open-pdf-row', '');
    const descriptor = describeRecordUrl(tab.url);
    const icon = text('span', 'source-icon', descriptor.kind === 'web' ? 'WEB' : 'PDF');
    const info = text('div', 'open-pdf-info', '');
    info.append(text('strong', '', deriveRecordTitle(tab, descriptor)), text('small', '', recordLabel({...descriptor, type: tab.url.startsWith('file:') ? 'local' : 'online'})));
    const action = text('button', 'primary small-button', '添加');
    action.addEventListener('click', () => enroll('enroll-current', { tabId: tab.id, kind: descriptor.kind }, descriptor.url, action));
    row.append(icon, info, action);
    target.append(row);
  }
}
async function enroll(type, details, url, button) {
  if (button) button.disabled = true;
  $('#add-status').textContent = '正在添加记录…';
  // Enroll first, then request optional PDF source access in the same gesture.
  const enrollment = command(type, { ...details, shelfId: addPicker.value });
  let permission;
  try { permission = url ? requestCoverPermission(url) : Promise.resolve(false); }
  catch { permission = Promise.resolve(false); }
  try {
    const result = await enrollment;
    const allowed = await permission.catch(() => false);
    $('#add-status').textContent = result.added ? '记录已添加到「我的记录」' : '该链接已存在';
    if (allowed && result.book) {
      await command('generate-cover', { bookId: result.book.id });
      if (recordKind(result.book) === 'pdf') $('#add-status').textContent = '已添加，封面正在后台生成…';
    } else if (recordKind(result.book) === 'pdf' && result.added) {
      $('#add-status').textContent = '已添加，封面可在「我的记录」中授权生成';
    }
    await load();
    show('records');
  } catch (error) { $('#add-status').textContent = error.message; }
  finally { if (button) button.disabled = false; }
}
$('#online-form').addEventListener('submit', event => {
  event.preventDefault();
  const descriptor = describeRecordUrl($('#online-url').value, $('#link-is-pdf').checked ? 'pdf' : undefined);
  if (!descriptor || !/^https?:/.test(descriptor.url)) { $('#add-status').textContent = '请输入有效的网页或 PDF 链接'; return; }
  enroll('enroll-link', descriptor, descriptor.url, $('#online-form button'));
});
$('#search').addEventListener('input', () => { state.search = $('#search').value.toLocaleLowerCase(); render(); });

// Backups are deliberately explicit: never send private PDF paths or links
// to any server, and never clear existing records during an import.
$('#export-backup').addEventListener('click', async () => {
  const button = $('#export-backup');
  button.disabled = true;
  $('#records-status').textContent = '正在整理本地阅读记录…';
  try {
    const { backup } = await command('export-backup');
    inspectBackup(backup);
    const data = new Blob([JSON.stringify(backup)], { type: 'application/json' });
    const url = URL.createObjectURL(data);
    try {
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'WebLibrary-backup-' + new Date().toISOString().slice(0, 10) + '.json';
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
    } finally {
      // Keep the blob URL alive until the browser has started the download.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    }
    $('#records-status').textContent = `备份已生成：${backup.records.length} 条记录、${backup.categories.length} 个类别。请妥善保管下载文件。`;
  } catch (error) {
    $('#records-status').textContent = '导出失败：' + error.message;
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
    if (file.size > BACKUP_MAX_BYTES) throw new Error('备份文件超过 10 MB 限制');
    let backup;
    try { backup = JSON.parse(await file.text()); }
    catch { throw new Error('备份 JSON 文件无法解析'); }
    const details = inspectBackup(backup);
    if (!confirm(`即将导入 ${details.records} 条阅读记录和 ${details.categories} 个类别。将与当前数据合并，不会删除现有记录。是否继续？`)) return;
    $('#records-status').textContent = '正在恢复阅读记录…';
    const result = await command('import-backup', { backup });
    await load();
    $('#records-status').textContent = `恢复完成：新增 ${result.addedRecords} 条记录、${result.addedCategories} 个类别；${result.existingRecords} 条已有记录已安全合并。`;
  } catch (error) {
    $('#records-status').textContent = '导入失败：' + error.message;
  } finally {
    button.disabled = false;
    event.target.value = '';
  }
});


function renderFilters() {
  const container = $('#category-filters');
  container.replaceChildren();
  const all = [{ id: 'all', name: '全部类别' }, ...state.categories];
  if (!all.some(cat => cat.id === state.category)) state.category = 'all';
  for (const category of all) {
    const count = state.records.filter(book => category.id === 'all' || book.shelfId === category.id).length;
    const button = text('button', 'filter-chip' + (category.id === state.category ? ' active' : ''), `${category.name} · ${count}`);
    button.type = 'button';
    button.addEventListener('click', () => { state.category = category.id; render(); });
    container.append(button);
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
    state.readingView = view;
    render();
    $('#reading-views').querySelector('[data-reading-view="' + view + '"]')?.focus();
  });
  const filtered = filterReadingRecords(state.records, state);
  $('#summary').textContent = `${state.records.length} 条记录 · ${state.records.filter(b => recordKind(b) === 'web').length} 网页 / ${state.records.filter(b => recordKind(b) === 'pdf' && b.type === 'local').length} 本地 PDF / ${state.records.filter(b => recordKind(b) === 'pdf' && b.type === 'online').length} 在线 PDF`;
  const area = $('#records');
  area.replaceChildren();
  if (!filtered.length) {
    area.append(text('div', 'empty-state', state.records.length ? '没有符合当前筛选条件的记录。' : '这里还没有记录。点击「添加记录」收藏网页或 PDF。'));
    return;
  }
  const groups = state.categories.filter(category => filtered.some(book => book.shelfId === category.id));
  // A non-existing category is grouped into Uncategorized to preserve access.
  const unfiled = filtered.filter(book => !state.categories.some(category => category.id === book.shelfId));
  if (unfiled.length) groups.push({ id: '__missing', name: '未分类' });
  for (const category of groups) {
    const books = filtered.filter(book => category.id === '__missing'
      ? !state.categories.some(cat => cat.id === book.shelfId)
      : book.shelfId === category.id).sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
    const section = text('section', 'record-group', '');
    const heading = text('div', 'group-header', '');
    heading.append(text('h2', '', category.name), text('span', 'muted', `${books.length} 条`));
    section.append(heading);
    const rows = text('div', 'record-rows', '');
    for (const book of books) rows.append(recordRow(book));
    section.append(rows);
    area.append(section);
  }
}
function recordRow(book) {
  const row = text('article', 'record-row', '');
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
  description.append(text('strong', 'record-title', book.title));
  const origin = text('div', 'source-meta', '');
  origin.append(text('span', 'source-tag', recordLabel(book)));
  const file = text('span', 'file-origin', book.url);
  file.title = book.url;
  origin.append(file);
  description.append(origin);
  const meta = text('div', 'record-meta', '');
  meta.append(createReadingStatusLabel(document, book));
  meta.append(text('span', '', `最近阅读 ${date(book.lastOpenedAt)}`));
  meta.append(text('span', '', `阅读约 ${duration(book.readSeconds)}`));
  meta.append(text('span', '', `打开 ${book.openCount} 次`));
  description.append(meta);
  const status = isWeb ? undefined : state.coverStatuses[book.id];
  if (status?.state === 'permission-required') {
    description.append(text('small', 'cover-info', '封面尚未授权，点击左侧「授权生成」'));
  } else if (status?.state === 'error') {
    const reason = text('small', 'cover-info cover-error', '封面失败：' + (status.error || '请重试'));
    reason.title = status.error || '封面生成失败';
    description.append(reason);
  }
  const right = text('div', 'record-controls', '');
  const categoryMount = text('div', 'inline-category', '');
  const picker = createCategoryPicker(categoryMount, {
    getCategories: () => state.categories,
    createCategory: async name => {
      const result = await command('create-category', { name });
      if (!state.categories.some(cat => cat.id === result.category.id)) state.categories.push(result.category);
      return result;
    },
    onSelect: async shelfId => {
      if (shelfId === book.shelfId) return;
      try { await command('move-book', { bookId: book.id, shelfId }); }
      catch (error) { $('#records-status').textContent = error.message; }
    }
  });
  picker.select(book.shelfId);
  categoryPickers.push(picker);
  right.append(categoryMount);
  const actions = text('div', 'row-actions', '');
  const open = text('button', 'primary small-button', isWeb ? '打开网页' : '继续阅读');
  open.type = 'button';
  open.addEventListener('click', async () => {
    try { await chrome.tabs.create({ url: book.url }); }
    catch (error) { $('#records-status').textContent = '无法打开文件：' + error.message; }
  });
  const menu = createReadingStatusMenu(document, book, {
    onStatus: async status => {
      await command('set-reading-status', {bookId:book.id, status});
      await load();
    },
    onRemove: async () => {
      if (!confirm(`删除「${book.title}」的阅读记录？这不会删除原网页或 PDF 文件。`)) return;
      await command('remove-book', {bookId:book.id});
      await removeCover(book.id);
      await load();
    },
    onError: error => { $('#records-status').textContent = error.message; }
  });
  actions.append(open, menu);
  right.append(actions);
  row.append(preview, description, right);
  return row;
}
function renderCover(book, target) {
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
    img.alt = 'PDF 第一页封面';
    target.replaceChildren(img);
  };
  const fallback = () => {
    if (!isCurrent()) return;
    if (shouldRecoverCover(status, { missing: true }) && !coverAttempts.has(book.id)) {
      coverAttempts.add(book.id);
      command('recover-cover', { bookId: book.id }).catch(console.warn);
    }
    if (status?.state === 'rendering') {
      target.append(text('span', 'cover-hint', '生成中…'));
      return;
    }
    const button = text('button', 'retry-cover',
      status?.state === 'permission-required' ? '授权生成'
      : status?.state === 'error' ? '重试封面' : '生成封面');
    button.title = status?.error || '生成 PDF 第一页封面，可能需要来源网站的访问授权';
    button.addEventListener('click', () => {
      // Must begin in this genuine user click gesture.
      const permission = requestCoverPermission(book.url).catch(() => false);
      button.disabled = true;
      button.textContent = '生成中…';
      permission.then(allowed => {
        if (!allowed) throw new Error('未授权读取 PDF，记录仍可正常使用');
        return command('generate-cover', { bookId: book.id });
      }).catch(error => {
        button.disabled = false;
        button.textContent = '重试封面';
        $('#records-status').textContent = error.message;
      });
    });
    target.append(button);

  };
  coverObjectUrl(book).then(blobUrl => {
    if (blobUrl) showBlob(blobUrl);
    else fallback();
  }).catch(() => fallback());
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.books || changes.shelves || changes.coverStatuses)) load().catch(console.error);
});
load().catch(console.error);
