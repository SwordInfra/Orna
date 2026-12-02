/* Pure metadata helpers shared by the background worker and extension pages.
   A record is tracked only if the user explicitly enrolled it. */
export function normalizePdfUrl(raw, { allowSuffixlessOnline = false } = {}) {
  if (!raw || typeof raw !== 'string' || cloudReaderPath(raw)) return null;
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

// Legacy records without a kind were explicitly enrolled as PDFs.
export function recordKind(book) {
  return book.kind === 'web' ? 'web' : 'pdf';
}
export function normalizeWebUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim() || cloudReaderPath(raw)) return null;
  try {
    const url = new URL(raw.trim());
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    return url.href;
  } catch { return null; }
}
export function cloudReaderPath(raw){
  try{
    const u=new URL(raw);
    if(u.origin==='https://swordlab.dev'&&/^\/api\/orna\/v1\/pdf\/[A-Za-z0-9_-]{43}\/content$/.test(u.pathname)&&u.searchParams.has('ticket'))return u.pathname;
    if(u.protocol==='https:'&&!u.port&&!u.username&&!u.password&&/^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/.test(u.hostname)&&/^\/orna-storage\/[^/]+\/[A-Za-z0-9_-]{43}\/[a-f0-9-]{36}\/[^/]+\.pdf$/i.test(u.pathname)&&u.searchParams.has('X-Amz-Signature'))return u.origin+u.pathname;
  }catch{}
  return null;
}
export function describeRecordUrl(raw, kind) {
  if(cloudReaderPath(raw))return null;
  if (kind !== undefined && !['pdf', 'web'].includes(kind)) return null;
  const pdf = kind === 'web' ? null : normalizePdfUrl(raw, { allowSuffixlessOnline: kind === 'pdf' });
  if (pdf) return {url: pdf, kind: 'pdf'};
  if (kind === 'pdf') return null;
  const web = normalizeWebUrl(raw);
  return web ? {url: web, kind: 'web'} : null;
}
export function findTrackedRecord(books, raw) {
  const alias=cloudReaderPath(raw);
  if(alias)return books.find(b=>b.tracked===true&&recordKind(b)==='pdf'&&b.cloudReader?.path===alias);
  const web = normalizeWebUrl(raw);
  const pdf = normalizePdfUrl(raw, { allowSuffixlessOnline: true });
  return books.find(b => b.tracked === true && recordKind(b) === 'web' && web && b.url === web)
    || books.find(b => b.tracked === true && recordKind(b) === 'pdf' && pdf && b.url === pdf);
}
// The signed destination is a reader URL, never a new record identity.
// Strip only the fragment; the query is required to download signed bytes.
export function readerDocumentUrl(raw){
  if(!cloudReaderPath(raw))return normalizePdfUrl(raw,{allowSuffixlessOnline:true});
  const url=new URL(raw);url.hash='';return url.href;
}
export function matchTrackedPdfTab(books,tab,scope){
  if(!tab||tab.pendingUrl||tab.status!=='complete')return null;
  const book=findTrackedRecord(books,tab.url);
  if(!book||recordKind(book)!=='pdf')return null;
  if(cloudReaderPath(tab.url)&&(!scope||book.cloudReader?.scope!==scope))return null;
  return book;
}
// Storage availability is independent of the original record source.
// A local PDF remains local even when a private cloud copy exists.
export function cloudStoredLocal(book,status){
  return recordKind(book)==='pdf'&&book.type==='local'&&status?.status==='stored';
}
export function recordSource(book){
  return recordKind(book)==='web'?'web':book.type==='local'?'local':'online';
}
export function recordLabel(book) {
  return {web:'网页',local:'本地 PDF',online:'在线 PDF'}[recordSource(book)];
}
export function deriveRecordTitle(tab, descriptor) {
  if (descriptor.kind === 'pdf') return deriveBookTitle(tab, descriptor.url);
  const title = (tab?.title || '').trim();
  const url = new URL(descriptor.url);
  return title || (url.hostname + (url.pathname === '/' ? '' : url.pathname));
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
  const descriptor = describeRecordUrl(input.url, input.kind ?? 'pdf');
  if (!descriptor || (input.kind === undefined && !input.allowSuffixlessOnline && !normalizePdfUrl(input.url))) {
    throw new Error('请先打开 PDF 或网页，或输入有效的链接。');
  }
  const { url, kind } = descriptor;
  const tracked = books.filter(book => book.tracked === true);
  const existing = findTrackedRecord(tracked, url);
  if (existing) return { books: tracked, book: existing, added: false };
  const book = {
    id: crypto.randomUUID(),
    url,
    type: classifyPdfUrl(url),
    kind,
    title: (input.title || '').trim() || deriveRecordTitle(null, descriptor),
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
  const match = findTrackedRecord(books, raw);
  const i = books.indexOf(match);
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
  const match = findTrackedRecord(books, raw);
  const i = books.indexOf(match);
  if (i < 0 || !Number.isFinite(seconds) || seconds <= 0) return books;
  return books.map((book, index) => index === i
    ? { ...book, readSeconds: (book.readSeconds || 0) + Math.round(seconds) }
    : book);
}

// A user-supplied title is the existing record's title, not a new record.
// All background activity and backup merges preserve this field.
export const MAX_RECORD_TITLE_LENGTH = 1024;
export function renameRecord(books, bookId, rawTitle) {
  const title = typeof rawTitle === 'string' ? rawTitle.trim() : '';
  if (!title || title.length > MAX_RECORD_TITLE_LENGTH) throw new Error('请输入 1–1024 个字符的标题。');
  const index = books.findIndex(book => book.id === bookId && book.tracked === true);
  if (index < 0) throw new Error('记录不存在。');
  if (books[index].title === title) return books;
  return books.map((book,i) => i === index ? {...book,title} : book);
}
