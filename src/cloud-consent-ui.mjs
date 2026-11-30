import {CLOUD_STATUS_KEY} from './cloud-status.mjs';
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
  note.textContent=t('完整记录同步会在 SwordLab 保存已收藏链接、标题、类别和阅读状态（非端到端加密）；不上传 PDF 正文、本地路径或封面。');
  const button=doc.createElement('button');button.className='outline';button.type='button';
  button.textContent=t('同意并同步记录');
  const logo=doc.createElement('img');
  logo.src='assets/orna-cloud.svg';logo.alt='';logo.width=24;logo.height=24;
  panel.append(logo,note,button);mount.before(panel);
  let generation=0,busy=false;
  const send=type=>api.runtime.sendMessage({namespace:'orna-cloud',type});
  async function update(){
    const id=++generation;
    try{
      const result=await send('snapshot');
      if(id!==generation)return;
      panel.hidden=!(result?.ok&&result.state==='enabled'&&result.consentRequired===true);
      button.disabled=busy||result?.syncState==='syncing';
    }catch{if(id===generation)panel.hidden=true;}
  }
  button.addEventListener('click',async()=>{
    if(busy||panel.hidden)return;
    busy=true;button.disabled=true;
    try{await send('consent');}catch{/* keep the action available for retry */}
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
