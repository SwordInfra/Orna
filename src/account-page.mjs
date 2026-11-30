import {initLocale,t} from './i18n.mjs';
await initLocale();
const $=id=>document.getElementById(id);
const login=$('account-login'),logout=$('account-logout'),retry=$('account-retry'),status=$('account-status');
const send=type=>chrome.runtime.sendMessage({namespace:'swordlab-account',type});
let busy=false,cloudBusy=false;
const cloudCard=$('cloud-card'), cloudStatus=$('cloud-status');
const cloudAttach=$('cloud-attach'),cloudSync=$('cloud-sync'),cloudRefresh=$('cloud-refresh');
const errorMessages={
  access_redirect:'账号服务返回了访问认证跳转，请联系 SwordLab 支持。',
  access_denied:'账号服务拒绝了访问，请重试或联系支持。',
  invalid_grant:'登录授权已失效，请重新登录。',
  service_unavailable:'账号服务暂不可用，请稍后重试。',
  network_error:'无法连接账号服务，请检查网络后重试。',
  invalid_response:'账号服务返回了无效响应，请稍后重试。',
  authorization_cancelled:'登录授权已取消，请重试。',
  authorization_failed:'无法完成浏览器登录授权，请重试。',
  invalid_callback:'登录授权回调无效，请重新登录。',
  storage_error:'无法保存登录凭据，请检查浏览器设置。',
  rate_limited:'请求过于频繁，请稍后重试。',
  permission_denied:'需要允许 Orna 访问 SwordLab 才能登录。'
};
function setStatus(message,tone='info'){
  status.textContent=t(message);status.dataset.tone=tone;
}
function showError(code){setStatus(Object.hasOwn(errorMessages,code)?errorMessages[code]:'登录未完成，请重试。','error');}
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
  if(unavailable&&result.error)showError(result.error);
  else setStatus(unavailable?'暂时无法验证账号，请重试。':signedIn?'已登录':'尚未登录',unavailable?'error':signedIn?'success':'info');
}
async function action(type){
  if(busy)return;busy=true;
  for(const button of [login,logout,retry])button.disabled=true;
  setStatus('正在检查账号…');
  try{
    const result=await send(type);
    if(!result?.ok)throw Object.assign(new Error('Account request failed'),{code:result?.error});
    render(result);
    if(result.revoked===false)setStatus('已在本机退出，但远端会话撤销失败。','error');
  }catch(error){
    if(type==='login'){render({state:'signed-out'});showError(error.code);}
    else render({state:'unavailable',error:error.code});
  }finally{busy=false;for(const button of [login,logout,retry])button.disabled=false;}
}
login.onclick=async()=>{
  // Request only the account service, under this explicit user gesture. The
  // existing optional HTTP/HTTPS patterns cover this narrower permission.
  try{
    if(!await chrome.permissions.request({origins:['https://swordlab.dev/*']})){
      showError('permission_denied');return;
    }
    await action('login');
  }catch{showError('permission_denied');}
};logout.onclick=()=>action('logout');retry.onclick=()=>action('status');
await action('status');
