/* Pure metadata helpers shared by the background worker and extension pages.
   A PDF is tracked only if the user explicitly enrolled it. */
export function normalizePdfUrl(raw, { allowSuffixlessOnline = false } = {}) {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const url = new URL(raw.trim());
    if (!['file:', 'http:', 'https:'].includes(url.protocol)) return null;
    if (url.username || url.password) return null;
    if (url.protocol === 'file:' && url.host && url.host !== 'localhost') return null;
    const path = decodeURIComponent(url.pathname).toLowerCase();
    if (!path.endsWith('.pdf') && !(allowSuffixlessOnline && ['http:', 'https:'].includes(url.protocol))) return null;
    url.hash = '';
    return url.href;
  } catch { return null; }
}

export function classifyPdfUrl(url) {
  return new URL(url).protocol === 'file:' ? 'local' : 'online';
}

export function deriveBookTitle(tab, url) {
  let filename = '';
  try { filename = decodeURIComponent(new URL(url).pathname.split('/').pop() || ''); }
  catch { /* filename fallback below */ }
  const fallback = filename.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').trim() || 'Untitled PDF';
  const title = (tab?.title || '').trim();
  if (!title || title.toLowerCase() === 'pdf' || /^file:\/\//i.test(title)) return fallback;
  return title;
}

export function enrollBook(books, input, now, shelfId) {
  const url = normalizePdfUrl(input.url, { allowSuffixlessOnline: Boolean(input.allowSuffixlessOnline) });
  if (!url) throw new Error('请先打开 PDF 文件，或输入有效的在线 PDF 链接。');
  const tracked = books.filter(book => book.tracked === true);
  const existing = tracked.find(book => book.url === url);
  if (existing) return { books: tracked, book: existing, added: false };
  const book = {
    id: crypto.randomUUID(),
    url,
    type: classifyPdfUrl(url),
    title: (input.title || '').trim() || deriveBookTitle(null, url),
    tracked: true,
    shelfId,
    firstOpenedAt: now,
    lastOpenedAt: now,
    openCount: 1,
    readSeconds: 0
  };
  return { books: [...tracked, book], book, added: true };
}

export function touchTrackedBook(books, raw, now) {
  const url = normalizePdfUrl(raw, { allowSuffixlessOnline: true });
  const i = books.findIndex(book => book.tracked === true && book.url === url);
  if (i < 0) return books;
  const old = books[i];
  const next = {
    ...old,
    lastOpenedAt: now,
    openCount: (old.openCount || 0) + (now - old.lastOpenedAt > 30000 ? 1 : 0)
  };
  return books.map((b, index) => index === i ? next : b);
}

export function addReadingSeconds(books, raw, seconds) {
  const url = normalizePdfUrl(raw, { allowSuffixlessOnline: true });
  const i = books.findIndex(book => book.tracked === true && book.url === url);
  if (i < 0 || !Number.isFinite(seconds) || seconds <= 0) return books;
  return books.map((book, index) => index === i
    ? { ...book, readSeconds: (book.readSeconds || 0) + Math.round(seconds) }
    : book);
}
