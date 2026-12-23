import { describeRecordUrl, findTrackedRecord } from './core.mjs';
import { BOOK_INDEX, bookKey } from './record-store.mjs';

// The sentinel is not a persisted category ID.
export const NEW_CATEGORY = '__new_category__';

export function resolveAddTarget({mode,tab,url}) {
  if (mode === 'link') {
    const target = describeRecordUrl(url);
    return target && /^https?:/.test(target.url) ? target : null;
  }
  return describeRecordUrl(tab?.url);
}

export function buildAddAction({target,mode,tabId,category,name}) {
  if (!target) throw new Error('请选择有效的网页或 PDF。');
  const params = mode === 'link' ? {url:target.url} : {tabId,expectedUrl:target.url};
  if (category === NEW_CATEGORY) {
    const trimmed = (name || '').trim();
    if (!trimmed || trimmed.length > 40) throw new Error('请输入 1–40 个字符的类别名称。');
    return {type:'create-category-and-enroll',params:{...params,name:trimmed}};
  }
  return {type:mode === 'link' ? 'enroll-link' : 'enroll-current',params:{...params,shelfId:category}};
}

// On Add we need membership for pasted URLs and only one full record for
// the current title, shelf and preview. A Reader tab is matched exclusively
// by the ID resolved by the background controller for this account.
export async function readAddTarget(store, {url, reader = false, bookId}) {
  const {index, shelves = []} = await store.readIndex(['shelves']);
  const match = reader
    ? index.find(entry => entry.tracked === true && entry.id === bookId)
    : findTrackedRecord(index, url);
  const book = match && await store.get(match.id);
  const existing = book?.tracked === true && book.id === match.id &&
    (reader || findTrackedRecord([book], url)) ? book : undefined;
  return {index, shelves, existing};
}

// An enrollment may notify the popup before or after its reply. Use changes
// only as invalidations; the command reply and scoped reads own the data.
export function addNeedsRefresh(changes, {index, shelves, existing}) {
  if (changes.libraryReset) return true;
  if (changes[BOOK_INDEX]) {
    const next = changes[BOOK_INDEX].newValue;
    if (next?.length !== index.length || index.some((book,i) => {
      const entry = next[i];
      return book.id !== entry.id || book.url !== entry.url || book.tracked !== entry.tracked ||
        book.kind !== entry.kind || book.cloudReader?.path !== entry.cloudReader?.path;
    })) return true;
  }
  if (changes.shelves) {
    const next = changes.shelves.newValue;
    if (next?.length !== shelves.length || shelves.some((s,i) => s.id !== next[i].id || s.name !== next[i].name)) return true;
  }
  const change = existing && changes[bookKey(existing.id)];
  if (!change) return false;
  return ['id','url','kind','tracked','title','shelfId'].some(key => change.newValue?.[key] !== existing[key]);
}
