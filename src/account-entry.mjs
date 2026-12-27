import {t} from './i18n.mjs';
import {ACCOUNT_BADGE_KEY} from './account-client.mjs';
export function installAccountEntry(doc=document,browser=chrome){
  const button=doc.querySelector('[data-account-entry]');
  if(!button)return;
  button.addEventListener('click',async()=>{
    const url=browser.runtime.getURL('src/account.html');
    const tabs=(await browser.tabs.query({})).filter(tab=>tab.url===url);
    if(tabs.length){await browser.tabs.update(tabs[0].id,{active:true});await browser.windows.update(tabs[0].windowId,{focused:true});}
    else await browser.tabs.create({url});
  });
  const profile=button.querySelector('.activity-profile');
  let generation=0,expiry;
  function renderProfile(value){
    if(!profile)return;
    clearTimeout(expiry);
    const name=value?.state==='signed-in'&&!value.error?value.displayName||'':'';
    profile.hidden=!name;
    const label=profile.querySelector('strong');
    if(label)label.textContent=name;
    const words=name.split(/\s+/);
    const initials=words.length>1?[words[0],words.at(-1)]:words;
    profile.querySelector('.activity-initials').textContent=initials.map(s=>Array.from(s)[0]).join('').toUpperCase();
    const badge=profile.querySelector('.activity-plan');
    if(!badge)return;
    const remaining=value?.planExpiresAt-Date.now();
    badge.hidden=!name||!['plus','pro'].includes(value.plan)||!(remaining>0);
    badge.textContent=badge.hidden?'':value.plan.toUpperCase();
    if(!badge.hidden)expiry=setTimeout(refresh,Math.min(remaining,2147483647));
  }
  // The library never starts an account or billing request.
  async function refresh(){
    const version=++generation;
    const value=await browser.runtime.sendMessage({namespace:'swordlab-account',type:'local-status'}).catch(()=>null);
    if(version!==generation)return;
    renderProfile(value);
    if(!value)return;
    const signedIn=value.state==='signed-in';
    button.dataset.accountState=signedIn?'signed-in':'signed-out';
    const label=value.error==='device_limit_reached'?t('管理设备'):signedIn?t('账号'):t('登录');
    const caption=button.querySelector('.account-entry-label');
    if(caption){caption.textContent=label;button.setAttribute('aria-label',label);button.title=label;}
    else button.textContent=label;
  }
  refresh();
  browser.storage.onChanged.addListener((changes,area)=>{
    if(area==='local'&&changes.swordlabAccountCredential){
      renderProfile(null);
      refresh();
    }else if(profile&&area==='session'&&changes[ACCOUNT_BADGE_KEY])refresh();
  });
}
