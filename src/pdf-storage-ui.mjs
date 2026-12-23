import {cloudPdfUrl} from './cloud-progress.mjs';
import {cloudStoredLocal,recordKind} from './core.mjs';
// Keep the canonical Orna Cloud silhouette from assets/orna-cloud.svg
// (Lucide, ISC; attribution retained in the original asset).
// All state layers share one 24-unit canvas; retry changes only data-status.
function cloudStatusSvg(doc){
  const ns='http://www.w3.org/2000/svg';
  function node(tag,attributes,parent){
    const el=doc.createElementNS(ns,tag);
    for(const [name,value] of Object.entries(attributes))el.setAttribute(name,value);
    parent?.append(el);return el;
  }
  const svg=node('svg',{viewBox:'0 0 24 24','aria-hidden':'true',focusable:'false'});
  node('path',{class:'cloud-silhouette',d:'M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z',fill:'currentColor',stroke:'currentColor','stroke-width':'2','stroke-linecap':'round','stroke-linejoin':'round'},svg);
  node('path',{class:'cloud-check',d:'M8 13.5l3.2 3.2 5.6-5.6',fill:'none',stroke:'#fff','stroke-width':'1.9','stroke-linecap':'round','stroke-linejoin':'round'},svg);
  const spinner=node('g',{class:'cloud-spinner',fill:'none',stroke:'#fff','stroke-width':'1.6','stroke-linecap':'round','stroke-linejoin':'round'},svg);
  node('path',{d:'M9.4 13.5a3.6 3.6 0 0 1 6.5-2.1 M15.9 13.5a3.6 3.6 0 0 1-6.5 2.1 M15.9 8.9v2.5h-2.5 M9.4 18.1v-2.5h2.5'},spinner);
  const error=node('g',{class:'cloud-error'},svg);
  node('circle',{cx:'13',cy:'13.5',r:'4.5',fill:'#E16B75'},error);
  node('path',{d:'M13 11v3',stroke:'#fff','stroke-width':'1.7','stroke-linecap':'round'},error);
  node('circle',{cx:'13',cy:'16',r:'.8',fill:'#fff'},error);
  return svg;
}
// Losing access does not prove a confirmed copy was removed.
const visibleStatus=entry=>entry.status==='stored'&&entry.reason==='pdf_storage_not_entitled'?'error':entry.status;
function displayStatus(book,entry){
  return entry&&(cloudStoredLocal(book,entry)||entry.title===book.title)&&['stored','error','uploading'].includes(entry.status)?visibleStatus(entry):'missing';
}
// Only values actually represented by the UI may invalidate a cloud icon.
// The last check time, retry time and internal counters are scheduling data.
const errorLabels={
  storage_quota_exceeded:'PDF 云存储空间不足，释放空间后点击重试',
  pdf_provider_authorization_required:'PDF 存储授权失效，请在控制台重新授权后重试',
  pdf_provider_unavailable:'PDF 存储服务暂不可用，请检查控制台设置后重试',
  pdf_storage_not_entitled:'PDF 云存储权益不足，请检查套餐后重试',
  pdf_missing:'云端 PDF 已丢失或发生变化，请检查存储服务后重试',
  drive_object_changed:'云端 PDF 已丢失或发生变化，请检查存储服务后重试',
  drive_object_mismatch:'云端 PDF 已丢失或发生变化，请检查存储服务后重试',
  drive_integrity_mismatch:'云端 PDF 已丢失或发生变化，请检查存储服务后重试'
};
const errorLabel=reason=>Object.hasOwn(errorLabels,reason)?errorLabels[reason]:'PDF 云存储失败，点击重试';
const presentation=entry=>entry?JSON.stringify([visibleStatus(entry),entry.title,entry.status==='missing'?entry.reason:visibleStatus(entry)==='error'?errorLabel(entry.reason):undefined]):null;
export function recordListDataChanged(change){
  return Boolean(change&&JSON.stringify(change.oldValue)!==JSON.stringify(change.newValue));
}
export function pdfStorageUiChanged(change){
  if(!change)return false;
  const a=change.oldValue||{},b=change.newValue||{};
  if(a.scope!==b.scope||a.enabled!==b.enabled||a.localEnabled!==b.localEnabled)return true;
  const ar=a.records||{},br=b.records||{};
  return [...new Set([...Object.keys(ar),...Object.keys(br)])].some(id=>presentation(ar[id])!==presentation(br[id]));
}
export function updatePdfCloudIcons(doc,books,next,previous,t=s=>s,onRetry=()=>{}){
  const byId=new Map(books.map(book=>[book.id,book]));
  for(const row of doc.querySelectorAll('[data-record-id]')){
    const book=byId.get(row.dataset.recordId);
    if(!book||presentation(next[book.id])===presentation(previous[book.id]))continue;
    const old=row.querySelector('.pdf-cloud-icon');
    const icon=createPdfCloudIcon(doc,book,next[book.id],t,onRetry);
    if(old&&icon)old.replaceWith(icon);
  }
}
export function createPdfCloudIcon(doc,book,entry,t=s=>s,onRetry=()=>{}){
  // Local records need the indicator even before catalog enrollment or the
  // first storage status check, exactly like online PDFs.
  if(!cloudPdfUrl(book)&&!(book?.tracked&&book.type==='local'&&recordKind(book)==='pdf'))return null;
  const status=displayStatus(book,entry);
  const label=t(status==='error'?errorLabel(entry?.reason):status==='missing'&&entry?.reason==='local_file_permission_required'?'本地 PDF 需要在扩展详情中开启「允许访问文件网址」。':status==='missing'&&entry?.reason==='local_file_unlinked'?'本地源路径不可用':{stored:'PDF 已存储到云端',error:'PDF 云存储失败，点击重试',uploading:'PDF 正在上传',missing:'PDF 尚未存储到云端'}[status]);
  const icon=doc.createElement(status==='error'?'button':'span');
  icon.className='pdf-cloud-icon';icon.dataset.status=status;
  icon.append(cloudStatusSvg(doc));
  if(status==='error'){
    icon.type='button';
    icon.addEventListener('click',event=>{
      event.preventDefault();event.stopPropagation();
      if(icon.disabled)return;
      icon.disabled=true;icon.dataset.status='uploading';icon.title=t('PDF 正在上传');icon.setAttribute('aria-label',icon.title);
      const restore=()=>{icon.disabled=false;icon.dataset.status='error';icon.title=label;icon.setAttribute('aria-label',label);};
      let result;try{result=onRetry(book.id);}catch{restore();return;}
      Promise.resolve(result).then(result=>{
        if(result?.accepted===false)restore();
      },restore);
    });
  }else icon.setAttribute('role','img');
  icon.setAttribute('aria-label',label);icon.title=label;
  return icon;
}
// Keep the status action before the flexible URL so even a truncated link
// never moves or obscures the cloud indicator.
export function createRecordUrlGroup(doc,book,entry,t=s=>s,onRetry=()=>{}){
  const group=doc.createElement('span');group.className='source-url-group';
  const icon=createPdfCloudIcon(doc,book,entry,t,onRetry);
  if(icon)group.append(icon);
  const file=doc.createElement('span');file.className='file-origin';
  file.textContent=book.url||(cloudStoredLocal(book,entry)?'Orna Cloud':t('本地源路径不可用'));file.title=file.textContent;
  group.append(file);
  return group;
}
export async function readPdfStorageStatuses(api=chrome){
  try{
    const result=await api.runtime.sendMessage({namespace:'orna-pdf-storage',type:'snapshot'});
    return result?.ok?result.records:{};
  }catch{return {};}
}

export async function retryPdfStorage(bookId,api=chrome){
  const result=await api.runtime.sendMessage({namespace:'orna-pdf-storage',type:'retry',bookId});
  return {accepted:!!(result?.ok&&result.accepted)};
}
