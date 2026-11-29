import {initLocale,t} from './i18n.mjs';
await initLocale();
const $=id=>document.getElementById(id);
const login=$('account-login'),logout=$('account-logout'),retry=$('account-retry'),status=$('account-status');
const send=type=>chrome.runtime.sendMessage({namespace:'swordlab-account',type});
let busy=false,cloudBusy=false;
const cloudCard=$('cloud-card'), cloudStatus=$('cloud-status');
const cloudAttach=$('cloud-attach'),cloudSync=$('cloud-sync'),cloudRefresh=$('cloud-refresh');
async function cloudAction(type){
  if(cloudBusy||cloudCard.hidden)return;
  cloudBusy=true;
  for(const button of [cloudAttach,cloudSync,cloudRefresh])button.disabled=true;
  try{
    const result=await chrome.runtime.sendMessage({namespace:'orna-cloud',type});
    if(!result?.ok)throw Error('Cloud unavailable');
    const enabled=result.state==='enabled';
    cloudAttach.hidden=result.state!=='account-changed'||result.mode!=='orna_cloud';cloudSync.hidden=!enabled;
    cloudStatus.textContent=enabled?(result.lastSyncAt?'Orna Cloud · '+t('最近同步：{0}',new Date(result.lastSyncAt).toLocaleString()):'Orna Cloud · '+t('同步已开启')):result.state==='account-changed'?t('账号已切换，请确认是否关联本机阅读进度。'):result.state==='unsupported'?t('当前同步模式暂不受此版本支持。'):result.state==='mode-changed'?t('同步模式已变更，请刷新设置。'):result.state==='signed-out'?t('尚未登录'):t('同步未开启');
  }catch{cloudAttach.hidden=true;cloudSync.hidden=true;cloudStatus.textContent=t('云端同步暂不可用，请重试。');}
  finally{cloudBusy=false;for(const button of [cloudAttach,cloudSync,cloudRefresh])button.disabled=false;}
}
cloudAttach.onclick=()=>cloudAction('attach');
cloudSync.onclick=()=>cloudAction('sync');
cloudRefresh.onclick=()=>cloudAction('status');
window.addEventListener('focus',()=>cloudAction('status'));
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
