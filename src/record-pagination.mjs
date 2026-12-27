import { t } from './i18n.mjs';
export const PAGE_SIZE = 10;

// Enrolled URLs are canonical. Local paths and generated row IDs can differ
// between devices even for the same cloud record.
function readingKey(book){
  if(book.type==='local')return 'local:'+(book.cloudLocalId||book.id);
  return (book.kind==='web'?'web:':'pdf:')+(book.url||book.id);
}
export function compareReadingOrder(a,b,timeA,timeB){
  if(timeA!==timeB)return timeB-timeA;
  const left=readingKey(a),right=readingKey(b);
  return left<right?-1:left>right?1:0;
}

export function compareRecords(a,b,rank) {
  if(rank){
    const timeA=rank(a),timeB=rank(b);
    if(timeA||timeB)return compareReadingOrder(a,b,timeA,timeB);
  }
  return (b.lastOpenedAt || 0) - (a.lastOpenedAt || 0) ||
    (b.firstOpenedAt || 0) - (a.firstOpenedAt || 0) ||
    String(a.id).localeCompare(String(b.id));
}

export function paginateRecords(records, requestedPage = 1, pageSize = PAGE_SIZE, rank) {
  const ordered = [...records].sort((a,b) => compareRecords(a,b,rank));
  const total = ordered.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.max(1, Math.min(totalPages, Number.isFinite(requestedPage) ? Math.trunc(requestedPage) : 1));
  const offset = (page - 1) * pageSize;
  return {items:ordered.slice(offset,offset+pageSize),total,totalPages,page,
    start:total ? offset+1 : 0,end:Math.min(offset+pageSize,total)};
}

export function renderPagination(root, result, onSelect) {
  const {total,totalPages,page,start,end} = result;
  const doc = root.ownerDocument;
  root.replaceChildren();
  root.hidden = !total;
  if (!total) return;
  const info = doc.createElement('span');
  info.className = 'pagination-info';
  info.textContent = t('显示 {0}–{1} 条，共 {2} 条',start,end,total);
  root.append(info);
  if (totalPages === 1) return;
  const controls = doc.createElement('div');
  controls.className = 'pagination-controls';
  function button(label, target, action) {
    const node = doc.createElement('button');
    node.type = 'button';
    node.className = 'page-button';
    node.textContent = label;
    if (action) {
      node.dataset.pageAction = action;
      node.disabled = target < 1 || target > totalPages;
    } else {
      node.dataset.page = String(target);
      node.setAttribute('aria-label', t('第 {0} 页',target));
      if (target === page) node.setAttribute('aria-current','page');
    }
    node.addEventListener('click',()=>{ if (target !== page) onSelect(target); });
    controls.append(node);
  }
  button(t('上一页'),page-1,'prev');
  const pages = [...new Set([1,totalPages,...Array.from({length:5},(_,i)=>page+i-2).filter(n=>n>=1 && n<=totalPages)])].sort((a,b)=>a-b);
  let previous = 0;
  for (const n of pages) {
    if (n - previous > 1) {
      const ellipsis = doc.createElement('span');
      ellipsis.className = 'page-ellipsis';
      ellipsis.textContent = '…';
      ellipsis.setAttribute('aria-hidden','true');
      controls.append(ellipsis);
    }
    button(String(n),n);
    previous = n;
  }
  button(t('下一页'),page+1,'next');
  root.append(controls);
}
