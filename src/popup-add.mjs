import { describeRecordUrl, findTrackedRecord, normalizePdfUrl } from './core.mjs';
import { BOOK_INDEX, BOOK_PREFIX, bookKey } from './record-store.mjs';

// The sentinel is not a persisted category ID.
export const NEW_CATEGORY = '__new_category__';

export function resolveAddTarget({mode,tab,url}) {
  if (mode === 'link') {
    const target = describeRecordUrl(url);
    return target && /^https?:/.test(target.url) ? target : null;
  }
  return describeRecordUrl(tab?.url);
}

export function buildAddAction({target,mode,tabId,category,name,title}) {
  if (!target) throw new Error('请选择有效的网页或 PDF。');
  const params = mode === 'link' ? {url:target.url} : {tabId,expectedUrl:target.url};
  if (title?.trim()) params.title = title.trim();
  // If a live stream disappears, do not silently save its address as a web page.
  if(mode==='current'&&target.kind==='pdf'&&!normalizePdfUrl(target.url))params.expectedKind='pdf';
  if (category === NEW_CATEGORY) {
    const trimmed = (name || '').trim();
    if (!trimmed || trimmed.length > 40) throw new Error('请输入 1–40 个字符的类别名称。');
    return {type:'create-category-and-enroll',params:{...params,name:trimmed}};
  }
  return {type:mode === 'link' ? 'enroll-link' : 'enroll-current',params:{...params,shelfId:category}};
}

// A Reader tab is matched exclusively by the ID resolved for this account.
// The address and categories can be read concurrently. Enrollment rechecks
// both in a single transaction on submit.
export async function readAddTarget(store, {url, reader = false, bookId}) {
  const [shelves,book] = await Promise.all([
    store.shelves(),
    reader ? bookId && store.get(bookId) : url && store.findTracked(url)
  ]);
  const existing = book?.tracked === true &&
    (reader ? book.id === bookId : findTrackedRecord([book],url)) ? book : undefined;
  return {shelves,existing};
}

// A committed change can arrive before or after the command reply. Only
// invalidate a matching target, and never trust the event as a saved value.
export function addNeedsRefresh(changes, {url, shelves, existing}) {
  if (changes.libraryReset || changes[BOOK_INDEX]) return true;
  if (changes.shelves) {
    const next = changes.shelves.newValue;
    if (next?.length !== shelves.length || shelves.some((s,i) => s.id !== next[i].id || s.name !== next[i].name)) return true;
  }
  const change = existing && changes[bookKey(existing.id)];
  if (change && ['id','url','kind','tracked','title','shelfId'].some(key => change.newValue?.[key] !== existing[key])) return true;
  return Boolean(url) && Object.keys(changes).some(key=>{
    if (!key.startsWith(BOOK_PREFIX)) return false;
    const book = changes[key].newValue;
    return book && book.id !== existing?.id && Boolean(findTrackedRecord([book],url));
  });
}
