import {initLocale,t} from './i18n.mjs';
await initLocale();
const $=id=>document.getElementById(id);
const login=$('account-login'),logout=$('account-logout'),retry=$('account-retry'),status=$('account-status');
const send=type=>chrome.runtime.sendMessage({namespace:'swordlab-account',type});
let busy=false,cloudBusy=false;
const cloudCard=$('cloud-card'), cloudStatus=$('cloud-status');
const cloudEnable=$('cloud-enable'),cloudSync=$('cloud-sync'),cloudDisable=$('cloud-disable');
async function cloudAction(type){
  if(cloudBusy||cloudCard.hidden)return;
  cloudBusy=true;
  for(const button of [cloudEnable,cloudSync,cloudDisable])button.disabled=true;
  try{
    const result=await chrome.runtime.sendMessage({namespace:'orna-cloud',type});
    if(!result?.ok)throw Error('Cloud unavailable');
    const enabled=result.state==='enabled';
    cloudEnable.hidden=enabled;cloudSync.hidden=!enabled;cloudDisable.hidden=!enabled&&result.state!=='account-changed';
    cloudStatus.textContent=enabled?(result.lastSyncAt?t('最近同步：{0}',new Date(result.lastSyncAt).toLocaleString()):t('同步已开启')):t('同步未开启');
  }catch{cloudStatus.textContent=t('云端同步暂不可用，请重试。');}
  finally{cloudBusy=false;for(const button of [cloudEnable,cloudSync,cloudDisable])button.disabled=false;}
}
cloudEnable.onclick=()=>cloudAction('enable');
cloudSync.onclick=()=>cloudAction('sync');
cloudDisable.onclick=()=>cloudAction('disable');
function render(result){
  const signedIn=result?.state==='signed-in', unavailable=result?.state==='unavailable';
  $('account-profile').hidden=!signedIn;
  $('account-name').textContent=signedIn?result.user.name:'';
  $('account-email').textContent=signedIn?result.user.email:'';
  login.hidden=signedIn||unavailable;logout.hidden=!signedIn&&!unavailable;retry.hidden=!unavailable;
  cloudCard.hidden=!signedIn;if(signedIn)cloudAction('status');
  status.textContent=unavailable?t('暂时无法验证账号，请重试。'):signedIn?t('已登录'):t('尚未登录');
}
async function action(type){
  if(busy)return;busy=true;
  for(const button of [login,logout,retry])button.disabled=true;
  status.textContent=t('正在检查账号…');
  try{
    const result=await send(type);
    if(!result?.ok)throw new Error('Account request failed');
    render(result);
    if(result.revoked===false)status.textContent=t('已在本机退出，但远端会话撤销失败。');
  }catch{
    if(type==='login'){render({state:'signed-out'});status.textContent=t('登录未完成，请重试。');}
    else render({state:'unavailable'});
  }finally{busy=false;for(const button of [login,logout,retry])button.disabled=false;}
}
login.onclick=async()=>{
  // Request only the account service, under this explicit user gesture. The
  // existing optional HTTP/HTTPS patterns cover this narrower permission.
  try{
    if(!await chrome.permissions.request({origins:['https://swordlab.dev/*']})){
      status.textContent=t('登录未完成，请重试。');return;
    }
    await action('login');
  }catch{status.textContent=t('登录未完成，请重试。');}
};logout.onclick=()=>action('logout');retry.onclick=()=>action('status');
await action('status');
