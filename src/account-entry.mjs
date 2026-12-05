import {t} from './i18n.mjs';
export function installAccountEntry(doc=document,browser=chrome){
  const button=doc.querySelector('[data-account-entry]');
  if(!button)return;
  button.addEventListener('click',async()=>{
    const url=browser.runtime.getURL('src/account.html');
    const tabs=(await browser.tabs.query({})).filter(tab=>tab.url===url);
    if(tabs.length){await browser.tabs.update(tabs[0].id,{active:true});await browser.windows.update(tabs[0].windowId,{focused:true});}
    else await browser.tabs.create({url});
  });
  // No automatic network request from library pages. Only show cached signed-in
  // affordance; account page verifies the credential before displaying identity.
  const refresh=()=>browser.runtime.sendMessage({namespace:'swordlab-account',type:'local-status'}).then(value=>{
    const signedIn=value?.state==='signed-in';
    button.dataset.accountState=signedIn?'signed-in':'signed-out';
    const label=value?.error==='device_limit_reached'?t('管理设备'):signedIn?t('账号'):t('登录');
    const caption=button.querySelector('.account-entry-label');
    if(caption){caption.textContent=label;button.setAttribute('aria-label',label);button.title=label;}
    else button.textContent=label;
  }).catch(()=>{});
  refresh();
  browser.storage.onChanged.addListener((changes,area)=>{
    if(area==='local'&&changes.swordlabAccountCredential)refresh();
  });
}
