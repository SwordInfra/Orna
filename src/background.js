/* WebLibrary: PDF metadata and approximate foreground time. Never reads PDF bytes. */
const DEFAULT_SHELF = 'reading';
const ALARM_NAME = 'reading-tick';

function pdfUrl(raw) {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (!['file:', 'https:', 'http:'].includes(u.protocol)) return null;
    if (!decodeURIComponent(u.pathname).toLowerCase().endsWith('.pdf')) return null;
    u.hash = '';
    return u.href;
  } catch { return null; }
}

function bookTitle(tab, url) {
  let filename = '';
  try { filename = decodeURIComponent(new URL(url).pathname.split('/').pop() || ''); }
  catch { /* skip */ }
  const fallback = filename.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').trim() || 'Untitled PDF';
  const title = (tab?.title || '').trim();
  return title && title.toLowerCase() !== 'pdf' && !/^file:\/\//i.test(title)
    ? title : fallback;
}

let queue = Promise.resolve();
function serialWrite(fn) {
  const result = queue.then(fn);
  queue = result.catch(console.error);
  return result;
}

async function init() {
  const existing = await chrome.storage.local.get(['books', 'shelves']);
  const updates = {};
  if (!Array.isArray(existing.books)) updates.books = [];
  if (!Array.isArray(existing.shelves)) updates.shelves = [{ id: DEFAULT_SHELF, name: 'Reading' }];
  if (Object.keys(updates).length) await chrome.storage.local.set(updates);
  await chrome.alarms.create(ALARM_NAME, { periodInMinutes: 0.5 });
}

function recordTab(tab) {
  const url = pdfUrl(tab?.url || tab?.pendingUrl);
  if (!url) return Promise.resolve();
  return serialWrite(async () => {
    const { books = [] } = await chrome.storage.local.get('books');
    const now = Date.now();
    const i = books.findIndex(b => b.url === url);
    if (i < 0) {
      books.push({
        id: crypto.randomUUID(), url, title: bookTitle(tab, url),
        shelfId: DEFAULT_SHELF, firstOpenedAt: now, lastOpenedAt: now,
        openCount: 1, readSeconds: 0
      });
    } else {
      const previous = books[i];
      const newVisit = now - previous.lastOpenedAt > 30000;
      books[i] = { ...previous, lastOpenedAt: now, openCount: (previous.openCount || 0) + (newVisit ? 1 : 0) };
    }
    await chrome.storage.local.set({ books });
  });
}

async function scanTabs() {
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) await recordTab(tab);
}

async function readingTick() {
  const now = Date.now();
  const { lastTick } = await chrome.storage.session.get('lastTick');
  await chrome.storage.session.set({ lastTick: now });
  if (typeof lastTick !== 'number') return;
  const seconds = Math.max(0, Math.min(35, (now - lastTick) / 1000));
  if (seconds < 2 || await chrome.idle.queryState(60) !== 'active') return;
  const win = await chrome.windows.getLastFocused();
  if (!win?.focused) return;
  const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
  const url = pdfUrl(tab?.url);
  if (!url) return;
  await serialWrite(async () => {
    const { books = [] } = await chrome.storage.local.get('books');
    const i = books.findIndex(b => b.url === url);
    if (i < 0) return;
    books[i] = { ...books[i], readSeconds: (books[i].readSeconds || 0) + Math.round(seconds) };
    await chrome.storage.local.set({ books });
  });
}

chrome.runtime.onInstalled.addListener(() => { init().then(scanTabs).catch(console.error); });
chrome.runtime.onStartup.addListener(() => { init().then(scanTabs).catch(console.error); });
chrome.tabs.onUpdated.addListener((_id, changes, tab) => {
  if (changes.url || changes.status === 'complete') recordTab(tab).catch(console.error);
});
chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try { await recordTab(await chrome.tabs.get(tabId)); } catch { /* tab closed */ }
});
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === ALARM_NAME) readingTick().catch(console.error);
});
init().catch(console.error);
