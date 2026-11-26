import { filterReadingRecords } from './reading-status.mjs';
import { renderReadingViews, createReadingStatusLabel, createReadingStatusMenu, installReadingMenuDismiss, createMenuSafeRender } from './reading-status-ui.mjs';
import { renderWebFallback } from './web-covers.mjs';
import { describeRecordUrl, deriveRecordTitle, findTrackedRecord, recordKind, recordLabel } from './core.mjs';
import { createCategoryPicker } from './categories.mjs';
import { coverObjectUrl, requestCoverPermission } from './covers.mjs';
import { shouldRecoverCover } from './cover-state.mjs';

const $ = selector => document.querySelector(selector);
installReadingMenuDismiss(document);
const picker = createCategoryPicker($('#add-category-picker'), {
  getCategories: () => [{ id: 'reading', name: '未分类' }],
  createCategory: async name => {
    const typedLink = $('#online-url').value.trim();
    const descriptor = typedLink
      ? describeRecordUrl(typedLink, $('#link-is-pdf').checked ? 'pdf' : undefined)
      : currentDescriptor();
    if (typedLink && (!descriptor || !/^https?:/.test(descriptor.url))) throw new Error('请输入有效的网页或 PDF 链接');
    const currentUrl = descriptor?.url;
    // A new category and the chosen record are committed together.
    // Permissions are optional and only used for cover rendering.
    // Begin enrollment BEFORE asking permission; browser permission prompts
    // can close action popups, but the background command will still commit.
    const enrollment = currentUrl
      ? command('create-category-and-enroll', typedLink
        ? { name, ...descriptor }
        : { name, tabId: activeTab.id, kind: descriptor.kind })
      : command('create-category', { name });
    const permission = descriptor
      ? requestCoverPermission(currentUrl).catch(() => false)
      : Promise.resolve(false);
    const response = await enrollment;
    if (response.book) {
      message('已新建类别「' + name + '」，记录已归入该类别');
      if (await permission) {
        command('generate-cover', { bookId: response.book.id }).catch(console.warn);
      }
    } else {
      message('类别「' + name + '」已创建');
    }
    return response;
  }
});
let activeTab;
function currentDescriptor() {
  return describeRecordUrl(activeTab?.url, $('#current-is-pdf').checked ? 'pdf' : undefined);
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
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTab = tab;
  const { books = [], shelves = [], coverStatuses: statuses = {} } = await chrome.storage.local.get(['books', 'shelves', 'coverStatuses']);
  coverStatuses = statuses;
  records = books.filter(book => book.tracked === true);
  picker.refresh(shelves);
  const descriptor = currentDescriptor();
  const existing = findTrackedRecord(records, tab?.url);
  const display = existing || descriptor;
  const allowed = await chrome.extension.isAllowedFileSchemeAccess();
  $('#file-hint').hidden = allowed || !descriptor?.url.startsWith('file:');
  $('#current-kind-option').hidden = Boolean(existing) || describeRecordUrl(tab?.url)?.kind !== 'web';
  $('#add-current').disabled = !descriptor || Boolean(existing) || (descriptor.url.startsWith('file:') && !allowed);
  $('#add-current').textContent = existing ? '已添加到我的记录' : '添加当前记录';
  $('#current-title').textContent = existing?.title || (descriptor ? deriveRecordTitle(tab, descriptor) : '当前页面不支持收藏');
  $('#current-source').textContent = display
    ? (existing ? '已添加 · ' : '') + recordLabel({ ...display, type: display.url.startsWith('file:') ? 'local' : 'online' })
    : '你仍然可以使用下方的链接添加';
  $('.current-file-icon').textContent = display ? (recordKind(display) === 'web' ? 'WEB' : 'PDF') : '—';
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
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'compact-row';
    row.title = '继续阅读';
    const cover = document.createElement('span');
    cover.className = 'cover-mini';
    cover.textContent = recordKind(book) === 'web' ? 'WEB' : 'PDF';
    const body = document.createElement('span');
    body.className = 'compact-body';
    const title = document.createElement('strong');
    title.textContent = book.title;
    const detail = document.createElement('small');
    const coverStatus = recordKind(book) === 'pdf' ? coverStatuses[book.id] : undefined;
    const coverLabel = coverStatus?.state === 'rendering' ? ' · 封面生成中'
      : coverStatus?.state === 'permission-required' ? ' · 封面待授权'
      : coverStatus?.state === 'error' ? ' · 封面失败' : '';
    detail.textContent = `${recordLabel(book)} · ${date(book.lastOpenedAt)}${coverLabel}`;
    body.append(title, detail, createReadingStatusLabel(document, book));
    const arrow = document.createElement('span');
    arrow.textContent = '↗';
    arrow.className = 'arrow-light';
    row.append(cover, body, arrow);
    row.addEventListener('click', () => chrome.tabs.create({ url: book.url }));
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

async function add(type, params, coverUrl) {
  const button = type === 'enroll-current' ? $('#add-current') : $('#url-form button');
  button.disabled = true;
  message('正在添加…');
  // First start the durable background enrollment. Site permission prompts
  // can close the popup, so rendering must NOT depend on its survival.
  const enrollment = command(type, { ...params, shelfId: picker.value });
  let permission;
  try {
    permission = coverUrl ? requestCoverPermission(coverUrl).catch(() => false) : Promise.resolve(false);
  } catch {
    permission = Promise.resolve(false);
  }
  try {
    const result = await enrollment;
    message(result.added ? '记录已添加到「我的记录」' : '该链接已存在于「我的记录」');
    await load();
    const permitted = await permission;
    if (permitted && result.book) {
      if (recordKind(result.book) === 'pdf') message('记录已添加，封面正在后台生成');
      command('generate-cover', { bookId: result.book.id }).catch(console.warn);
    } else if (result.book && recordKind(result.book) === 'pdf' && result.added) {
      message('已添加；封面需要网站读取授权，可在「我的记录」中生成');
    }
  } catch (error) { message(error.message); }
  finally { if (type === 'enroll-current') await load().catch(console.warn); else button.disabled = false; }
}
$('#current-is-pdf').addEventListener('change', () => load().catch(console.error));
$('#add-current').addEventListener('click', () => {
  const descriptor = currentDescriptor();
  if (!descriptor) return;
  add('enroll-current', { tabId: activeTab.id, kind: descriptor.kind }, descriptor.url);
});
$('#url-form').addEventListener('submit', event => {
  event.preventDefault();
  const descriptor = describeRecordUrl($('#online-url').value, $('#link-is-pdf').checked ? 'pdf' : undefined);
  if (!descriptor || !/^https?:/.test(descriptor.url)) { message('请输入有效的网页或 PDF 链接'); return; }
  add('enroll-link', descriptor, descriptor.url);
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.books || changes.shelves || changes.coverStatuses)) load().catch(console.error);
});
load().catch(error => { message(error.message); });
