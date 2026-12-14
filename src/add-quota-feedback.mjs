import {LIBRARY_KEY} from './cloud-library.mjs';
import {PDF_STORAGE_KEY} from './cloud-pdf-storage.mjs';
import {BOOK_INDEX} from './record-store.mjs';
import {t} from './i18n.mjs';

export const SUBSCRIPTION_URL='https://swordlab.dev/console/orna/subscription/';
export const quotaMessage=reason=>t({
 records:'云同步记录数量已达上限，暂未同步。',
 storage:'云存储空间不足，PDF 暂未上传。',
 both:'云同步记录和存储额度不足，暂未同步。'
}[reason]||'');

// Observe actual server outcomes for the most recent successful local add,
// never historical errors or a background failure for another record.
// The page library storage facade rejects reads after account changes.
export function createAddQuotaFeedback(api,{onChange=()=>{},isActive=()=>true}={}){
 let current=null,generation=0,request=0,last=null;
 function clear(){generation++;current=null;last=null;}
 async function refresh(){
  if(!current||!isActive())return;
  const op=current,version=generation,id=++request;
  try{
   const data=await api.storage.local.get([LIBRARY_KEY,PDF_STORAGE_KEY,BOOK_INDEX]);
   if(version!==generation||id!==request||!isActive())return;
   if(!(data[BOOK_INDEX]||[]).some(book=>book.id===op.id)){if(last)onChange(op.id,null);clear();return;}
   const catalog=data[LIBRARY_KEY],pdf=data[PDF_STORAGE_KEY],entry=pdf?.records?.[op.id];
   const records=catalog?.mode==='orna_cloud'&&!catalog.consentRequired&&Object.entries(catalog.quotaRejected||{}).some(([key,r])=>r.bookId===op.id&&r.at>=op.since&&catalog.pending?.[key]?.mutation_id===r.mutationId);
   const storage=(pdf?.enabled||pdf?.localEnabled)&&['error','uploading'].includes(entry?.status)&&entry.reason==='storage_quota_exceeded'&&entry.checkedAt>=op.since;
   const reason=records&&storage?'both':records?'records':storage?'storage':null;
   if(last!==reason){last=reason;onChange(op.id,reason);}
  }catch{/* account changed or transient storage read; never guess quota */}
 }
 api.storage.onChanged.addListener((changes,area)=>{
  if(area==='local'&&(changes.libraryReset||changes[LIBRARY_KEY]||changes[PDF_STORAGE_KEY]||changes[BOOK_INDEX]))void refresh();
 });
 return {track(id,since=Date.now()){clear();current={id,since};void refresh();},clear,refresh};
}

export function installPopupAddFeedback(doc){
 const panel=doc.querySelector('#add-quota-feedback'),button=doc.querySelector('#add-current');
 const text=panel.querySelector('p'),link=panel.querySelector('a'),close=panel.querySelector('button');
 link.textContent=t('管理订阅')+' ↗';close.setAttribute('aria-label',t('关闭'));
 let reason=null,dismissed=null;
 close.addEventListener('click',()=>{dismissed=reason;panel.hidden=true;});
 function render(next){
  if(next!==reason)dismissed=null;
  reason=next;
  button.classList.toggle('is-local-only',!!next);
  if(!next){panel.hidden=true;return;}
  button.textContent=t('已添加到本地');
  panel.dataset.kind='warning';
  text.textContent=quotaMessage(next);
  link.hidden=false;
  panel.hidden=dismissed===next;
 }
 return {render,clear(){reason=null;dismissed=null;render(null);},error(value){
  reason=null;dismissed=null;button.classList.remove('is-local-only');
  panel.dataset.kind='error';text.textContent=value;link.hidden=true;panel.hidden=false;
 }};
}
