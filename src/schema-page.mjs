import {CURRENT_SCHEMA} from './data-schema.mjs';
import {resolveLanguage} from './i18n.mjs';

// The worker is the sole migration owner; no page may initialize its own
// schema runner. A missing response is not permission to proceed.
export async function requestSchemaReady(api=chrome){
  const response=await api.runtime.sendMessage({namespace:'orna-schema',type:'ready'});
  if(!response?.ok||response.version!==CURRENT_SCHEMA)throw Error('schema_unavailable');
  return response.version;
}
const messages={
  en:['Preparing your library…','Your library could not be opened','Your data has not been reset. Do not uninstall Orna or clear extension data. Try reloading. If the problem persists, contact SwordLab support to recover or back up your records before making changes.','Reload'],
  'zh-CN':['正在准备阅读记录…','暂时无法打开阅读记录','你的数据未被重置。请勿卸载 Orna 或清除扩展数据。请重新加载；若问题仍然存在，请联系 SwordLab 支持，先恢复或备份阅读记录。','重新加载'],
  'zh-TW':['正在準備閱讀紀錄…','暫時無法開啟閱讀紀錄','你的資料未被重設。請勿解除安裝 Orna 或清除擴充功能資料。請重新載入；若問題仍然存在，請聯絡 SwordLab 支援，先復原或備份閱讀紀錄。','重新載入'],
  ja:['読書記録を準備しています…','読書記録を開けませんでした','データはリセットされていません。Orna のアンインストールや拡張機能データの削除は行わないでください。再読み込みしても解決しない場合は、記録の復元やバックアップについて SwordLab サポートにお問い合わせください。','再読み込み']
};
export async function gateSchemaPage(doc=document,api=chrome){
  const browser=api.i18n?.getUILanguage?.()||'en';
  // UI language is a stable, read-only preference even in recovery.
  const preference=await api.storage.local.get('uiLanguage').catch(()=>({}));
  const msg=messages[resolveLanguage(preference.uiLanguage,browser)];
  const body=doc.body;
  // Prevent interaction with uninitialized UI. Normal fast startup does not
  // show a migration panel; long startup and failure get an accessible state.
  const children=[...body.children].map(node=>[node,node.inert]);
  for(const [node] of children)node.inert=true;
  const panel=doc.createElement('section');
  panel.className='schema-readiness';
  panel.setAttribute('role','status');
  panel.textContent=msg[0];
  const timer=setTimeout(()=>{body.append(panel);},200);
  try{await requestSchemaReady(api);return true;}
  catch{
    body.replaceChildren();
    const heading=doc.createElement('h2');heading.textContent=msg[1];
    const detail=doc.createElement('p');detail.textContent=msg[2];
    const retry=doc.createElement('button');retry.type='button';retry.textContent=msg[3];
    retry.onclick=()=>api.runtime.reload();
    const support=doc.createElement('a');support.href='mailto:contact@swordlab.dev';support.textContent='contact@swordlab.dev';
    const error=doc.createElement('section');error.className='schema-readiness';error.setAttribute('role','alert');
    error.append(heading,detail,retry,support);body.append(error);
    return false;
  }finally{clearTimeout(timer);panel.remove();for(const [node,inert] of children)node.inert=inert;}
}
