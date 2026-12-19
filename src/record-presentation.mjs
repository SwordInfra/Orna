import {t,getLocale} from './i18n.mjs';
import {recordKind,recordLabel} from './core.mjs';
import {createRecordUrlGroup} from './pdf-storage-ui.mjs';

const paths={
  eye:'M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  clock:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 7v5l3 2',
  book:'M3 4h5a4 4 0 0 1 4 3 4 4 0 0 1 4-3h5v14h-5a4 4 0 0 0-4 3 4 4 0 0 0-4-3H3z M12 7v14',
  finished:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M8 12l3 3 5-6',
  folder:'M3 7V5h7l2 3h9v12H3V7 M7 13h9 M13 10l3 3-3 3',
  trash:'M4 6h16 M9 6V3h6v3 M6 6l1 15h10l1-15 M10 10v7 M14 10v7',
  check:'M5 12l4 4 10-10',
  info:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z M12 11v6 M12 7v.5',
  chevronRight:'M9 6l6 6-6 6',
  link:'M10 13l4-4 M8 15l-2 2a4 4 0 0 1-6-6l5-5a4 4 0 0 1 6 0 M16 9l2-2a4 4 0 0 1 6 6l-5 5a4 4 0 0 1-6 0'
};
export function recordIcon(doc,name,className='record-icon'){
  const svg=doc.createElementNS('http://www.w3.org/2000/svg','svg');
  for(const [k,v] of Object.entries({viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':'1.7','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true',class:className}))svg.setAttribute(k,v);
  const path=doc.createElementNS(svg.namespaceURI,'path');
  path.setAttribute('d',paths[name]);svg.append(path);return svg;
}
const el=(d,tag,cls,content='')=>{const n=d.createElement(tag);n.className=cls;n.textContent=content;return n;};
function lastOpened(time,now){
  const date=new Date(time);
  if(!Number.isFinite(date.getTime())||!time)return t('尚未打开');
  const clock=date.toLocaleTimeString(getLocale(),{hour:'2-digit',minute:'2-digit',hour12:false});
  return date.toDateString()===new Date(now).toDateString()?t('今天 {0}',clock):date.toLocaleDateString(getLocale())+' '+clock;
}
function duration(seconds=0){
  const mins=Math.floor(seconds/60);
  return mins>=60?t('{0} 小时 {1} 分钟',Math.floor(mins/60),mins%60):t('{0} 分钟',mins);
}
// The first page is the starting position, not a recorded reading event.
function pdfPageInfo(book,coverStatus={}){
  const observed=Number.isSafeInteger(book.progress?.page)&&book.progress.page>0;
  const page=observed?book.progress.page:1;
  const total=[book.pdfMetadata?.url===book.url?book.pdfMetadata.pageCount:undefined,
    book.progress?.pageCount,coverStatus.url&&coverStatus.url!==book.url?undefined:coverStatus.pageCount]
    .find(count=>Number.isSafeInteger(count)&&count>=page);
  return {page,total,observed};
}
export function pdfPageLabel(book,coverStatus={}){
  const {page,total}=pdfPageInfo(book,coverStatus);
  return total?t('第 {0} / {1} 页',page,total):t('第 {0} 页',page);
}
// Share the same validated PDF progress between list, card, details and popup.
export function createPdfProgress(doc,book,coverStatus={}){
  const line=el(doc,'div','record-progress-line');
  const {page,total,observed}=pdfPageInfo(book,coverStatus);
  const fraction=total&&observed?page/total:0;
  const percent=Math.round(fraction*100);
  let track=null;
  if(recordKind(book)==='pdf'){
    line.append(el(doc,'span','pdf-reading-progress',pdfPageLabel(book,coverStatus)));
    if(total){
      line.append(el(doc,'span','record-progress-percent',percent+'%'));
      track=el(doc,'div','record-progress-track');
      track.setAttribute('role','progressbar');track.setAttribute('aria-label',t('阅读进度'));track.setAttribute('aria-valuenow',String(percent));
      const bar=el(doc,'span','record-progress-fill');bar.style.width=fraction*100+'%';track.append(bar);
    }
  }
  return {line,track};
}
export function createRecordMetadata(doc,book,coverStatus={}, {category,now=Date.now(),pdfStorageStatus,onRetry}={}){
  const result=el(doc,'div','record-details');
  const {line,track}=createPdfProgress(doc,book,coverStatus);
  line.prepend(el(doc,'span','source-tag',t(recordLabel(book))));
  result.append(line);
  if(track)result.append(track);
  const origin=el(doc,'div','source-meta');origin.append(createRecordUrlGroup(doc,book,pdfStorageStatus,t,onRetry));result.append(origin);
  const meta=el(doc,'div','record-meta');
  function item(cls,label,icon){
    const node=el(doc,'span','record-stat '+cls);
    if(icon)node.append(recordIcon(doc,icon));
    node.append(doc.createTextNode(label));meta.append(node);
  }
  item('record-open-count',t('打开 {0} 次',book.openCount??0),'eye');
  item('record-last-opened',t('上次打开：{0}',lastOpened(book.lastOpenedAt,now)),'clock');
  item('record-duration',t('阅读约 {0}',duration(book.readSeconds)));
  if(category)item('record-category-label',category);
  result.append(meta);return result;
}

export function createRecordEmptyState(doc,{hasRecords}){
  const empty=el(doc,'div','empty-state');
  if(hasRecords){
    empty.textContent=t('没有符合当前筛选条件的记录。');
    return empty;
  }
  const content=el(doc,'div','empty-state-content');
  const icon=el(doc,'span','empty-state-icon');
  icon.append(recordIcon(doc,'book'));
  content.append(icon,el(doc,'strong','empty-state-title',t('暂无阅读记录')),
    el(doc,'p','empty-state-description',t('打开网页或 PDF，然后点击浏览器工具栏中的 Orna 图标添加记录。')));
  empty.append(content);
  return empty;
}
