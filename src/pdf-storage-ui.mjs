import {cloudPdfUrl} from './cloud-progress.mjs';
export function createPdfCloudIcon(doc,book,entry,t=s=>s,onRetry=()=>{}){
  if(book.type==='local'||!cloudPdfUrl(book))return null;
  const status=entry?.title===book.title&&['stored','error','uploading'].includes(entry.status)?entry.status:'missing';
  const label=t({stored:'PDF 已存储到云端',error:'PDF 云存储失败，点击重试',uploading:'PDF 正在上传',missing:'PDF 尚未存储到云端'}[status]);
  const icon=doc.createElement(status==='error'?'button':'span');
  icon.className='pdf-cloud-icon';icon.dataset.status=status;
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
  file.textContent=book.url||t('本地文件待关联');file.title=file.textContent;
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
