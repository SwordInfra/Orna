import { READING_STATUSES } from './reading-status.mjs';
/* Portable, versioned Orna data snapshots. This module contains no
 * browser APIs, so imports can be validated completely before any write.
 */
import { describeRecordUrl, recordKind, classifyPdfUrl, normalizePdfUrl, normalizeWebUrl } from './core.mjs';

// Keep the persisted format stable across the Orna rebrand.
export const BACKUP_FORMAT = 'weblibrary-records';
export const BACKUP_VERSION = 4;
export const BACKUP_MAX_BYTES = 10 * 1024 * 1024;
const MAX_RECORDS = 20000;
const MAX_CATEGORIES = 2000;

function assert(condition, error) {
  if (!condition) throw new Error(error);
}
function string(value, label, max = 512) {
  assert(typeof value === 'string' && value.trim() && value.length <= max, label + '无效');
  return value;
}
function nonNegative(value, label) {
  assert(Number.isSafeInteger(value) && value >= 0, label + '无效');
  return value;
}
function validProgress(raw, backupVersion) {
  if (raw === undefined) return undefined;
  assert(raw && typeof raw === 'object' && !Array.isArray(raw), '阅读进度无效');
  assert(raw.version === 1 || (backupVersion >= 4 && raw.version === 2), '阅读进度版本不支持');
  if(raw.version === 2){
    const page=nonNegative(raw.page,'页码');
    assert(page>=1&&page<=10000000,'阅读进度页码超出范围');
    return {version:2,page,updatedAt:nonNegative(raw.updatedAt,'进度时间')};
  }
  const page = nonNegative(raw.page, '页码');
  const pageCount = nonNegative(raw.pageCount, '总页数');
  assert(page >= 1 && page <= pageCount, '阅读进度页码超出范围');
  assert(typeof raw.offset === 'number' && Number.isFinite(raw.offset)
    && raw.offset >= 0 && raw.offset <= 1, '页内进度无效');
  assert(typeof raw.zoom === 'number' && Number.isFinite(raw.zoom)
    && raw.zoom >= .5 && raw.zoom <= 3, '缩放比例无效');
  nonNegative(raw.updatedAt, '进度时间');
  return {
    version: 1, page, offset: raw.offset, zoom: raw.zoom,
    pageCount, updatedAt: raw.updatedAt
  };
}

function validateCategory(category) {
  assert(category && typeof category === 'object' && !Array.isArray(category), '类别格式无效');
  return {
    id: string(category.id, '类别 ID', 200),
    name: string(category.name, '类别名称', 40).trim()
  };
}
function validateRecord(book, version = BACKUP_VERSION) {
  assert(book && typeof book === 'object' && !Array.isArray(book), '记录格式无效');
  assert(book.tracked === true, '仅支持主动添加的阅读记录');
  const kind = book.kind ?? 'pdf';
  assert(['pdf', 'web'].includes(kind) && (version !== 1 || kind === 'pdf'), '记录类型无效');
  const descriptor = describeRecordUrl(book.url, kind);
  const unlinked=version>=5&&book.type==='local'&&kind==='pdf'&&book.url===''&&typeof book.cloudLocalId==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(book.cloudLocalId);
  const url = unlinked?'':descriptor?.url;
  assert((unlinked||url) && url.length <= 4096, '记录地址无效');
  assert(unlinked||book.type === classifyPdfUrl(url), 'PDF 来源类型无效');
  const record = {
    id: string(book.id, '记录 ID', 200),
    tracked: true,
    url,
    title: string(book.title, '记录名称', 1024),
    type: book.type,
    kind,
    shelfId: string(book.shelfId, '类别 ID', 200),
    firstOpenedAt: nonNegative(book.firstOpenedAt, '首次添加时间'),
    lastOpenedAt: nonNegative(book.lastOpenedAt, '最后阅读时间'),
    readSeconds: nonNegative(book.readSeconds, '阅读时长'),
    openCount: nonNegative(book.openCount, '打开次数')
  };
  if(version>=5&&book.type==='local'&&typeof book.cloudLocalId==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(book.cloudLocalId))record.cloudLocalId=book.cloudLocalId;
  assert(kind === 'pdf' || book.progress === undefined, '网页不支持 PDF 阅读进度');
  const progress = validProgress(book.progress, version);
  if (progress) record.progress = progress;
  if (book.readingStatus !== undefined) {
    assert(version >= 3 && READING_STATUSES.includes(book.readingStatus), '阅读状态无效');
    record.readingStatus = book.readingStatus;
  }
  if (book.finishedAt !== undefined) {
    assert(record.readingStatus === 'finished', '完成时间无效');
    record.finishedAt = nonNegative(book.finishedAt, '完成时间');
  }
  return record;
}
export function inspectBackup(raw) {
  assert(raw && typeof raw === 'object' && !Array.isArray(raw), '文件不是有效的 Orna 备份');
  assert(raw.format === BACKUP_FORMAT, '这不是 Orna 记录备份文件');
  assert([1, 2, 3, BACKUP_VERSION, 5].includes(raw.schemaVersion), '不支持此备份版本');
  assert(Array.isArray(raw.records) && raw.records.length <= MAX_RECORDS, '阅读记录数量不合法');
  assert(Array.isArray(raw.categories) && raw.categories.length <= MAX_CATEGORIES, '类别数量不合法');
  const categoryIds = new Set();
  for (const rawCategory of raw.categories) {
    const category = validateCategory(rawCategory);
    assert(!categoryIds.has(category.id), '备份中存在重复类别 ID');
    categoryIds.add(category.id);
  }
  const recordIds = new Set();
  for (const rawBook of raw.records) {
    const book = validateRecord(rawBook, raw.schemaVersion);
    assert(!recordIds.has(book.id), '备份中存在重复记录 ID');
    recordIds.add(book.id);
  }
  assert(new TextEncoder().encode(JSON.stringify(raw)).byteLength <= BACKUP_MAX_BYTES, '备份文件过大');
  return { records: raw.records.length, categories: raw.categories.length };
}
export function createBackup(data, at = new Date().toISOString()) {
  const version=(data.books||[]).some(b=>b.tracked&&b.type==='local'&&b.cloudLocalId)?5:BACKUP_VERSION;
  const snapshot = {
    format: BACKUP_FORMAT,
    schemaVersion: version,
    exportedAt: at,
    categories: (data.shelves || []).map(validateCategory),
    records: (data.books || []).filter(book => book.tracked === true).map(book => validateRecord(book,version))
  };
  inspectBackup(snapshot);
  return snapshot;
}

/* Merge never removes existing records; URL matches keep the current record
 * ID (so existing local cover images retain their associations). */
export function mergeBackup(current, incoming) {
  inspectBackup(incoming);
  const shelves = (current.shelves || []).map(category => ({ ...category }));
  const books = (current.books || []).map(book => ({ ...book }));
  const byCategoryId = new Map(shelves.map(cat => [cat.id, cat]));
  const byCategoryName = new Map(shelves.map(cat => [cat.name.toLocaleLowerCase(), cat]));
  const categoryIdMap = new Map();
  let addedCategories = 0;
  for (const raw of incoming.categories) {
    const category = validateCategory(raw);
    const byId = byCategoryId.get(category.id);
    const existing = byId?.name === category.name
      ? byId : byCategoryName.get(category.name.toLocaleLowerCase());
    if (existing) {
      categoryIdMap.set(category.id, existing.id);
      continue;
    }
    const id = byCategoryId.has(category.id) ? crypto.randomUUID() : category.id;
    const next = { id, name: category.name };
    shelves.push(next);
    byCategoryId.set(id, next);
    byCategoryName.set(category.name.toLocaleLowerCase(), next);
    categoryIdMap.set(category.id, id);
    addedCategories++;
  }
  if (!shelves.some(cat => cat.id === 'reading')) {
    const next = { id: 'reading', name: '未分类' };
    shelves.push(next);
    addedCategories++;
  }
  const ids = new Set(books.map(book => book.id));
  const webUrls = new Map(), pdfUrls = new Map();
  function indexRecord(book, index) {
    if (book.tracked !== true) return;
    const kind = recordKind(book);
    const url = describeRecordUrl(book.url, kind)?.url;
    if (url) (kind === 'web' ? webUrls : pdfUrls).set(url, index);
  }
  books.forEach(indexRecord);
  let addedRecords = 0;
  let existingRecords = 0;
  for (const raw of incoming.records) {
    const imported = validateRecord(raw, incoming.schemaVersion);
    imported.shelfId = categoryIdMap.get(imported.shelfId) || 'reading';
    const linkedIndex=imported.cloudLocalId?books.findIndex(b=>b.type==='local'&&(b.cloudLocalId===imported.cloudLocalId||b.id===imported.cloudLocalId)):-1;
    const index = linkedIndex>=0?linkedIndex:webUrls.get(normalizeWebUrl(imported.url))
      ?? pdfUrls.get(normalizePdfUrl(imported.url, {allowSuffixlessOnline: true}));
    if (index !== undefined) {
      existingRecords++;
      const previous = books[index];
      // Never overwrite user's local title, category, ID or more recent
      // reading metadata. Reimports are safe and idempotent.
      books[index] = {
        ...previous,
        ...(!previous.url&&imported.url?{url:imported.url}:{}),
        ...(!previous.cloudLocalId&&imported.cloudLocalId?{cloudLocalId:imported.cloudLocalId}:{}),
        firstOpenedAt: Math.min(previous.firstOpenedAt, imported.firstOpenedAt),
        lastOpenedAt: Math.max(previous.lastOpenedAt, imported.lastOpenedAt),
        readSeconds: Math.max(previous.readSeconds, imported.readSeconds),
        openCount: Math.max(previous.openCount, imported.openCount),
        // An explicit local choice wins; otherwise restore the imported choice.
        ...(!READING_STATUSES.includes(previous.readingStatus) && imported.readingStatus
          ? { readingStatus: imported.readingStatus, ...(imported.finishedAt !== undefined ? {finishedAt: imported.finishedAt} : {}) } : {}),
        ...(recordKind(previous) === 'pdf' && imported.progress && (!previous.progress
          || imported.progress.updatedAt > previous.progress.updatedAt)
          ? { progress: imported.progress } : {})
      };
      continue;
    }
    if (ids.has(imported.id)) imported.id = crypto.randomUUID();
    ids.add(imported.id);
    indexRecord(imported, books.length);
    books.push(imported);
    addedRecords++;
  }
  return { books, shelves, addedRecords, existingRecords, addedCategories };
}
