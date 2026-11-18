/* WebLibrary: opt-in PDF metadata and approximate foreground time.
   NEVER read PDF bytes, intercept PDF rendering, or auto-enroll new URLs. */
import {
  normalizePdfUrl, deriveBookTitle, enrollBook, touchTrackedBook, addReadingSeconds
} from './core.mjs';

const DEFAULT_SHELF = 'reading';
const ALARM_NAME = 'reading-tick';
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
  } else if (existing.shelves.some(s => s.id === DEFAULT_SHELF && s.name === 'Reading')) {
    updates.shelves = existing.shelves.map(s => s.id === DEFAULT_SHELF && s.name === 'Reading' ? { ...s, name: '未分类' } : s);
  }
  if (Object.keys(updates).length) await chrome.storage.local.set(updates);
  await chrome.alarms.create(ALARM_NAME, { periodInMinutes: 0.5 });
}
const ready = init().catch(error => {
  console.error('WebLibrary initialization failed:', error);
  throw error;
});

async function updateKnownTab(tab) {
  const url = normalizePdfUrl(tab?.url || tab?.pendingUrl, { allowSuffixlessOnline: true });
  if (!url) return;
  await serialWrite(async () => {
    await ready;
    const { books = [] } = await chrome.storage.local.get('books');
    const next = touchTrackedBook(books, url, Date.now());
    if (next !== books) await chrome.storage.local.set({ books: next });
  });
}

async function handleAction(message) {
  await ready;
  switch (message.type) {
    case 'enroll-current': {
      const tab = await chrome.tabs.get(message.tabId);
      const url = normalizePdfUrl(tab?.url || tab?.pendingUrl);
      if (!url) throw new Error('当前标签页不是可识别的 PDF。请先打开在线或本地 PDF，再点击添加。');
      return addBook({ url, title: deriveBookTitle(tab, url) }, message.shelfId);
    }
    case 'enroll-online': {
      const url = normalizePdfUrl(message.url, { allowSuffixlessOnline: true });
      if (!url || !/^https?:\/\//i.test(url)) throw new Error('请输入有效的 http(s) PDF 链接。');
      return addBook({ url, title: message.title, allowSuffixlessOnline: true }, message.shelfId);
    }
    case 'remove-book': {
      const { books = [] } = await chrome.storage.local.get('books');
      await chrome.storage.local.set({ books: books.filter(b => b.id !== message.bookId) });
      return { removed: true };
    }
    case 'move-book': {
      const { books = [], shelves = [] } = await chrome.storage.local.get(['books', 'shelves']);
      if (!shelves.some(s => s.id === message.shelfId)) throw new Error('类别不存在。');
      if (!books.some(b => b.id === message.bookId)) throw new Error('书籍不存在。');
      await chrome.storage.local.set({ books: books.map(b => b.id === message.bookId ? { ...b, shelfId: message.shelfId } : b) });
      return { moved: true };
    }
    case 'create-category': {
      const name = validateNewCategoryName(message.name);
      const { shelves = [] } = await chrome.storage.local.get('shelves');
      assertCategoryUnique(shelves, name);
      const category = { id: crypto.randomUUID(), name };
      await chrome.storage.local.set({ shelves: [...shelves, category] });
      return { category };
    }
    case 'create-category-and-enroll': {
      // Resolve and validate the PDF BEFORE writing either category or record.
      // These two changes share a single storage.local.set commit.
      const name = validateNewCategoryName(message.name);
      let input;
      if (message.url !== undefined) {
        const url = normalizePdfUrl(message.url, { allowSuffixlessOnline: true });
        if (!url) throw new Error('PDF 地址无效，类别和记录均未创建。');
        input = { url, title: message.title, allowSuffixlessOnline: true };
      } else {
        const tab = await chrome.tabs.get(message.tabId);
        const url = normalizePdfUrl(tab?.url || tab?.pendingUrl);
        if (!url) throw new Error('当前标签页不是可识别的 PDF，类别和记录均未创建。');
        input = { url, title: deriveBookTitle(tab, url) };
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

function validateNewCategoryName(raw) {
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (!name || name.length > 40) throw new Error('请输入 1–40 个字符的类别名称。');
  return name;
}
function assertCategoryUnique(categories, name) {
  if (categories.some(category => category.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
    throw new Error('类别名称已存在。');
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

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.namespace !== 'weblibrary') return false;
  serialWrite(() => handleAction(message))
    .then(result => sendResponse({ ok: true, ...result }))
    .catch(error => sendResponse({ ok: false, error: error.message || String(error) }));
  return true;
});

chrome.tabs.onUpdated.addListener((_tabId, changes, tab) => {
  if (changes.url || changes.status === 'complete') updateKnownTab(tab).catch(console.error);
});
chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try { await updateKnownTab(await chrome.tabs.get(tabId)); } catch { /* tab closed */ }
});

async function readingTick() {
  await ready;
  const now = Date.now();
  const focusedWindow = await chrome.windows.getLastFocused();
  let url = null;
  if (focusedWindow?.focused && await chrome.idle.queryState(60) === 'active') {
    const [tab] = await chrome.tabs.query({ active: true, windowId: focusedWindow.id });
    url = normalizePdfUrl(tab?.url, { allowSuffixlessOnline: true });
  }
  const { books = [] } = await chrome.storage.local.get('books');
  if (!books.some(book => book.tracked === true && book.url === url)) url = null;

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

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === ALARM_NAME) readingTick().catch(console.error);
});
