import {t} from './i18n.mjs';

export function installLegacyRecoveryNotice(page,doc=document){
  const mount=doc.querySelector('#reading-views');
  if(!page.legacyLocked||!mount)return;
  const notice=doc.createElement('section');notice.className='library-consent';notice.setAttribute('role','status');
  const text=doc.createElement('p');
  text.textContent=t('旧版阅读数据已保留并锁定。已同步的记录可通过云同步恢复。');
  notice.append(text);mount.before(notice);
}
