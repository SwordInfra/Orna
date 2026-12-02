import {initLocale,t} from './i18n.mjs';
await initLocale();
const $=id=>document.getElementById(id);
const login=$('account-login'),logout=$('account-logout'),retry=$('account-retry'),status=$('account-status');
const send=type=>chrome.runtime.sendMessage({namespace:'swordlab-account',type});
let busy=false,awaitingAuthorization=false;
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
async function returnToRecords(signedIn=false){
  const url=chrome.runtime.getURL('src/library.html');
  const destination=url+(signedIn?'#signed-in':'#records');
  const current=await chrome.tabs.getCurrent();
  if(!current?.id){window.location.replace(destination);return;}
  const existing=(await chrome.tabs.query({})).find(tab=>tab.url?.split('#')[0]===url&&tab.id!==current.id);
  if(existing){
    await chrome.tabs.update(existing.id,{active:true,url:destination});
    await chrome.windows.update(existing.windowId,{focused:true});
    await chrome.tabs.remove(current.id);
  }else await chrome.tabs.update(current.id,{url:destination});
}
$('account-back').addEventListener('click',event=>{
  if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey||event.button!==0)return;
  event.preventDefault();
  returnToRecords().catch(()=>window.location.replace($('account-back').href));
});
function render(result){
  const signedIn=result?.state==='signed-in', unavailable=result?.state==='unavailable', authorizing=result?.state==='authorizing';
  awaitingAuthorization=authorizing;
  $('account-profile').hidden=!signedIn;
  $('account-name').textContent=signedIn?result.user.name:'';
  $('account-email').textContent=signedIn?result.user.email:'';
  login.hidden=signedIn||unavailable||authorizing;logout.hidden=!signedIn&&!unavailable&&!authorizing;retry.hidden=!unavailable&&!authorizing;
  logout.textContent=t(authorizing?'取消登录':'退出登录');
  retry.textContent=t(authorizing?'继续登录':'重试');
  $('account-avatar').textContent=signedIn?(Array.from(result.user.name.trim()||result.user.email)[0]||'?').toUpperCase():'';
  $('account-website').hidden=!signedIn;
  if(unavailable&&result.error)showError(result.error);
  else setStatus(unavailable?'暂时无法验证账号，请重试。':signedIn?'已登录':authorizing?'请在 SwordLab 标签页完成登录。':'尚未登录',unavailable?'error':signedIn?'success':'info');
}
async function action(type){
  if(busy)return;busy=true;
  for(const button of [login,logout,retry])button.disabled=true;
  setStatus('正在检查账号…');
  try{
    const result=await send(type);
    if(!result?.ok)throw Object.assign(new Error('Account request failed'),{code:result?.error});
    render(result);
    if(type==='login'&&result.state==='signed-in'){
      // Login completion returns to the library; ordinary Account visits stay here.
      try{await returnToRecords(true);}catch{window.location.replace(chrome.runtime.getURL('src/library.html')+'#signed-in');}
    }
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
};logout.onclick=()=>action('logout');retry.onclick=()=>action(awaitingAuthorization?'login':'status');
window.addEventListener('focus',()=>{if(!busy&&awaitingAuthorization)action('status');});
await action('status');
