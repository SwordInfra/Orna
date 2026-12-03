import {t} from './i18n.mjs';

// Never show the count, contents, identity hints or filenames of a locked
// legacy library. The active account only receives a generic recovery notice.
export async function installLegacyRecoveryNotice(page,doc=document){
  if(!page.scoped)return null;
  const mount=doc.querySelector('#reading-views');
  if(!mount)return null;
  try{
    const result=await page.send({namespace:'orna-legacy-recovery',type:'status'});
    await page.assertActive();
    if(!result?.ok||!result.legacyLocked||!mount.isConnected)return null;
    const notice=doc.createElement('section');notice.className='library-consent';notice.setAttribute('role','status');
    const text=doc.createElement('p');
    text.textContent=t('旧版阅读数据已保留。归属明确的云端记录可自动恢复，其余数据保持锁定，不会自动合并或上传。');
    notice.append(text);mount.before(notice);
    return notice;
  }catch{return null;}
}
