import { normalizePdfUrl, deriveBookTitle } from './core.mjs';
import { createCategoryPicker } from './categories.mjs';
import { coverObjectUrl, requestCoverPermission } from './covers.mjs';

const $ = selector => document.querySelector(selector);
const picker = createCategoryPicker($('#add-category-picker'), {
  getCategories: () => [{ id: 'reading', name: '未分类' }],
  createCategory: async name => {
    const currentUrl = normalizePdfUrl(activeTab?.url);
    // A new category and the current PDF are committed atomically.
    // Permissions are optional and only used for cover rendering.
    // Begin enrollment BEFORE asking permission; browser permission prompts
    // can close action popups, but the background command will still commit.
    const enrollment = currentUrl
      ? command('create-category-and-enroll', { name, tabId: activeTab.id })
      : command('create-category', { name });
    const permission = currentUrl
      ? requestCoverPermission(currentUrl).catch(() => false)
      : Promise.resolve(false);
    const response = await enrollment;
    if (response.book) {
      message('已新建类别「' + name + '」，当前 PDF 已归入该类别');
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
let records = [];
let coverStatuses = {};
const usedCoverUrls = new Set();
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
  const url = normalizePdfUrl(tab?.url);
  const known = normalizePdfUrl(tab?.url, { allowSuffixlessOnline: true });
  const existing = records.find(book => book.url === known);
  const allowed = await chrome.extension.isAllowedFileSchemeAccess();
  $('#file-hint').hidden = allowed;
  $('#add-current').disabled = !url || Boolean(existing) || (url.startsWith('file:') && !allowed);
  $('#add-current').textContent = existing ? '已添加到我的记录' : '添加当前记录';
  $('#current-title').textContent = existing?.title || (url ? deriveBookTitle(tab, url) : '当前页面不是 PDF');
  $('#current-source').textContent = existing
    ? '已添加 · ' + (existing.type === 'local' ? '本地文件' : '在线文件')
    : url ? (url.startsWith('file:') ? '本地文件' : '在线文件') : '你仍然可以使用下方的链接添加';
  showRecords();
}
function coverFor(book, target) {
  coverObjectUrl(book).then(url => {
    if (!url || !target.isConnected) { if (url) URL.revokeObjectURL(url); return; }
    usedCoverUrls.add(url);
    const img = document.createElement('img');
    img.alt = '';
    img.src = url;
    target.replaceChildren(img);
  }).catch(console.warn);
}
function showRecords() {
  const books = [...records].sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
  $('#record-count').textContent = books.length + ' 条';
  usedCoverUrls.forEach(url => URL.revokeObjectURL(url));
  usedCoverUrls.clear();
  const list = $('#recent-records');
  list.replaceChildren();
  if (!books.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = '还没有记录。在「添加记录」中添加一份 PDF 吧。';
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
    cover.textContent = 'PDF';
    const body = document.createElement('span');
    body.className = 'compact-body';
    const title = document.createElement('strong');
    title.textContent = book.title;
    const detail = document.createElement('small');
    const coverStatus = coverStatuses[book.id];
    const coverLabel = coverStatus?.state === 'rendering' ? ' · 封面生成中'
      : coverStatus?.state === 'permission-required' ? ' · 封面待授权'
      : coverStatus?.state === 'error' ? ' · 封面失败' : '';
    detail.textContent = `${book.type === 'local' ? '本地' : '在线'} · ${date(book.lastOpenedAt)}${coverLabel}`;
    body.append(title, detail);
    const arrow = document.createElement('span');
    arrow.textContent = '↗';
    arrow.className = 'arrow-light';
    row.append(cover, body, arrow);
    row.addEventListener('click', () => chrome.tabs.create({ url: book.url }));
    coverFor(book, cover);
    list.append(row);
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
    message(result.added ? '记录已添加到「我的记录」' : '这份 PDF 已存在于「我的记录」');
    await load();
    const permitted = await permission;
    if (permitted && result.book) {
      message('记录已添加，封面正在后台生成');
      command('generate-cover', { bookId: result.book.id }).catch(console.warn);
    } else if (result.book) {
      message('已添加；封面需要网站读取授权，可在「我的记录」中生成');
    }
  } catch (error) { message(error.message); }
  finally { button.disabled = false; }
}
$('#add-current').addEventListener('click', () => {
  const url = normalizePdfUrl(activeTab?.url);
  if (!url) return;
  add('enroll-current', { tabId: activeTab.id }, url);
});
$('#url-form').addEventListener('submit', event => {
  event.preventDefault();
  const url = $('#online-url').value.trim();
  add('enroll-online', { url }, url);
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.books || changes.shelves || changes.coverStatuses)) load().catch(console.error);
});
load().catch(error => { message(error.message); });
