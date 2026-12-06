import {CLOUD_STATUS_KEY} from './cloud-status.mjs';
import {BOOK_INDEX} from './record-store.mjs';
import {PDF_STORAGE_KEY} from './cloud-pdf-storage.mjs';
import {ACCOUNT_KEY} from './account-client.mjs';
import {t} from './i18n.mjs';

// Visible on My Records rather than requiring a user to discover Settings.
// Server-side account consent means a restored device never prompts again.
export function installLibraryConsent(doc=document,api=chrome){
  const mount=doc.querySelector('#reading-views');
  if(!mount)return;
  const panel=doc.createElement('section');
  panel.className='library-consent';panel.hidden=true;
  const note=doc.createElement('p');
  const consentNote=t('完整记录同步会在 SwordLab 保存已收藏链接、本地 PDF 源路径、标题、类别和阅读状态（非端到端加密）；同步 PDF 总页数和封面；PDF 正文仅在分别启用本地或在线 PDF 云存储后上传。');
  const button=doc.createElement('button');button.className='outline';button.type='button';
  panel.setAttribute('role','status');
  let action='consent';
  const link=doc.createElement('a');link.className='outline quota-manage';link.href='https://swordlab.dev/console/orna/subscription/';link.target='_blank';link.rel='noopener noreferrer';link.textContent=t('管理订阅');link.hidden=true;
  panel.append(note,button,link);mount.before(panel);
  let generation=0,busy=false;
  const send=type=>api.runtime.sendMessage({namespace:'orna-cloud',type});
  async function update(){
    const id=++generation;
    try{
      const result=await send('snapshot');
      if(id!==generation)return;
      const enabled=result?.ok&&result.state==='enabled';
      const consent=enabled&&result.consentRequired===true;
      const initial=enabled&&result.consentRequired===false&&!result.lastSyncAt;
      const syncing=initial&&result.syncState==='syncing';
      const failed=initial&&['error','offline'].includes(result.syncState);
      const quota=result?.ok&&result.reason==='record_quota_exceeded'&&!['disabled','signed-out'].includes(result.state);
      panel.hidden=!(consent||syncing||failed||quota);
      link.hidden=!quota;
      panel.classList.toggle('quota-notice',!!quota);
      action=consent?'consent':'sync';
      note.textContent=quota?t('云同步记录数量已达上限。新记录仍保存在本地，请释放云端名额后重试。'):consent?consentNote:syncing?t('正在同步…'):result?.syncState==='offline'?t('请检查网络连接后重试。'):t('云端同步暂不可用，请重试。');
      button.textContent=t(consent?'同意并同步记录':'立即同步');
      button.hidden=!(consent||failed||quota);
      button.disabled=busy||result?.syncState==='syncing';
    }catch{if(id===generation)panel.hidden=true;}
  }
  button.addEventListener('click',async()=>{
    if(busy||panel.hidden||button.hidden)return;
    busy=true;button.disabled=true;
    try{await send(action);}catch{/* keep the action available for retry */}
    finally{busy=false;void update();}
  });
  api.storage.onChanged.addListener((changes,area)=>{
    if(area!=='local')return;
    if(changes[ACCOUNT_KEY]){++generation;panel.hidden=true;}
    if(changes[ACCOUNT_KEY]||changes[CLOUD_STATUS_KEY])void update();
  });
  void update();
  return panel;
}


// PDF capacity is tracked by the account-scoped storage snapshot, not by
// transient upload messages. A single banner avoids one warning per record.
export function installPdfQuotaNotice(doc=document,api=chrome){
  const mount=doc.querySelector('#reading-views');
  if(!mount)return;
  const panel=doc.createElement('section');panel.className='library-consent quota-notice';panel.hidden=true;panel.setAttribute('role','status');
  const note=doc.createElement('p');note.textContent=t('PDF 云存储空间不足。阅读不受影响，释放云端空间后可重试上传。');
  const link=doc.createElement('a');link.className='outline quota-manage';link.href='https://swordlab.dev/console/orna/subscription/';link.target='_blank';link.rel='noopener noreferrer';link.textContent=t('管理订阅');
  panel.append(note,link);mount.before(panel);
  let generation=0;
  async function update(){
    const id=++generation;
    try{
      const result=await api.runtime.sendMessage({namespace:'orna-pdf-storage',type:'snapshot'});
      if(id!==generation)return;
      panel.hidden=!(result?.ok&&Object.values(result.records||{}).some(entry=>entry.status==='error'&&entry.reason==='storage_quota_exceeded'));
    }catch{if(id===generation)panel.hidden=true;}
  }
  api.storage.onChanged.addListener((changes,area)=>{
    if(area!=='local')return;
    if(changes[ACCOUNT_KEY]){generation++;panel.hidden=true;}
    if(changes[ACCOUNT_KEY]||changes[PDF_STORAGE_KEY]||changes[BOOK_INDEX])void update();
  });
  void update();return panel;
}
