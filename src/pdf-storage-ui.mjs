import {cloudPdfUrl} from './cloud-progress.mjs';
export function createPdfCloudIcon(doc,book,entry,t=s=>s){
  if(book.type==='local'||!cloudPdfUrl(book))return null;
  const status=entry?.title===book.title&&['stored','error'].includes(entry.status)?entry.status:'missing';
  const label=t({stored:'PDF 已存储到云端',error:'PDF 云存储失败',missing:'PDF 尚未存储到云端'}[status]);
  const icon=doc.createElement('span');
  icon.className='pdf-cloud-icon';icon.dataset.status=status;
  icon.setAttribute('role','img');icon.setAttribute('aria-label',label);icon.title=label;
  return icon;
}
export async function readPdfStorageStatuses(api=chrome){
  try{
    const result=await api.runtime.sendMessage({namespace:'orna-pdf-storage',type:'snapshot'});
    return result?.ok?result.records:{};
  }catch{return {};}
}
