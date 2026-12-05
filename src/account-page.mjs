import {initLocale,t} from './i18n.mjs';
await initLocale();
const $=id=>document.getElementById(id);
const login=$('account-login'),logout=$('account-logout'),retry=$('account-retry'),status=$('account-status');
const manage=$('account-manage-devices');
const send=(type,params={})=>chrome.runtime.sendMessage({namespace:'swordlab-account',type,...params});
const subscription=$('account-subscription'),startTrial=$('account-start-trial'),billingMessage=$('account-billing-message');
let billingUser=null,trialBusy=false,billingGeneration=0;
let busy=false, authorizing=false;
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
  device_limit_reached:'在线设备数量已达上限。请前往设备管理页面移除一台设备后重试。',
  device_session_required:'请更新 Orna 后重新登录。',
  billing_unavailable:'暂时无法获取订阅信息，请稍后重试。',
  trial_ineligible:'当前账号无法领取免费试用。',
  permission_denied:'需要允许 Orna 访问 SwordLab 才能登录。'
};
function setStatus(message,tone='info'){
  status.textContent=t(message);status.dataset.tone=tone;
}
function showError(code){manage.hidden=code!=='device_limit_reached';login.classList.toggle('primary',manage.hidden);login.classList.toggle('outline',!manage.hidden);setStatus(Object.hasOwn(errorMessages,code)?errorMessages[code]:'登录未完成，请重试。','error');}
async function returnToRecords(){
  const url=chrome.runtime.getURL('src/library.html');
  const destination=url+'#records';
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
function hideBilling(){billingGeneration++;subscription.hidden=true;startTrial.hidden=true;billingMessage.hidden=true;billingUser=null;}
function renderBilling(result,user){
  if(result?.ok!==true||result.enabled!==true||!['free','plus','pro'].includes(result.effective_plan)){hideBilling();return;}
  billingUser=user.id;
  $('account-plan').textContent={free:'Free',plus:'Plus',pro:'Pro'}[result.effective_plan];
  const date=Number.isSafeInteger(result.ends_at)?new Intl.DateTimeFormat(document.documentElement.lang,{dateStyle:'medium'}).format(result.ends_at):'';
  const detail=result.source==='trial'?t('Pro 试用至 {0}',date):result.source==='admin_grant'?t('赠送权益至 {0}',date):result.source==='subscription'?t('订阅权益至 {0}',date):result.trial?.status==='expired'?t('Pro 试用已结束。'):result.eligible?t('免费体验 7 天 Pro，无需信用卡，不会自动扣费。'):t('本地阅读始终免费。');
  $('account-plan-detail').textContent=detail;
  startTrial.hidden=!(result.eligible===true&&result.effective_plan==='free');
  billingMessage.hidden=true;subscription.hidden=false;
}
async function refreshBilling(user){
  hideBilling();
  const generation=billingGeneration;
  try{const r=await send('billing-status',{expectedUserId:user.id});if(generation===billingGeneration)renderBilling(r,user);}catch{}
}
startTrial.onclick=async()=>{
  if(trialBusy||busy||!billingUser||startTrial.hidden)return;
  const expectedUserId=billingUser;trialBusy=true;startTrial.disabled=true;
  billingMessage.hidden=true;
  try{
    const result=await send('start-trial',{expectedUserId});
    if(billingUser!==expectedUserId)return;
    if(!result?.ok||result.enabled!==true)throw Object.assign(Error('Trial unavailable'),{code:result?.error||'billing_unavailable'});
    renderBilling(result,{id:expectedUserId});
  }catch(error){
    if(billingUser===expectedUserId){billingMessage.textContent=t(errorMessages[error.code]||errorMessages.billing_unavailable);billingMessage.hidden=false;}
  }finally{trialBusy=false;startTrial.disabled=false;}
};
function render(result){
  hideBilling();manage.hidden=true;login.classList.add('primary');login.classList.remove('outline');
  const signedIn=result?.state==='signed-in', unavailable=result?.state==='unavailable';
  authorizing=result?.state==='authorizing';
  $('account-profile').hidden=!signedIn;
  $('account-name').textContent=signedIn?result.user.name:'';
  $('account-email').textContent=signedIn?result.user.email:'';
  login.hidden=signedIn||unavailable;logout.hidden=!signedIn&&!unavailable;retry.hidden=!unavailable;
  $('account-avatar').textContent=signedIn?(Array.from(result.user.name.trim()||result.user.email)[0]||'?').toUpperCase():'';
  $('account-website').hidden=!signedIn;
  if(signedIn&&result.offline){showError(result.error||'network_error');if(result.error==='device_limit_reached')retry.hidden=false;}
  else if(unavailable&&result.error)showError(result.error);
  else setStatus(unavailable?'暂时无法验证账号，请重试。':signedIn?'已登录':authorizing?'请在浏览器标签页完成登录或注册。':'尚未登录',unavailable?'error':signedIn?'success':'info');
}
async function action(type){
  if(busy)return;busy=true;
  for(const button of [login,logout,retry])button.disabled=true;
  setStatus('正在检查账号…');
  try{
    const result=await send(type);
    if(!result?.ok)throw Object.assign(new Error('Account request failed'),{code:result?.error});
    render(result);
    if(result.state==='signed-in'&&!result.offline&&result.user?.id)await refreshBilling(result.user);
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
const loginError=new URLSearchParams(window.location.hash.slice(1)).get('login-error');
if(loginError&&Object.hasOwn(errorMessages,loginError)){
  showError(loginError);
  const trialIntent=new URLSearchParams(window.location.hash.slice(1)).has('trial');
  window.history.replaceState(null,'',window.location.pathname+window.location.search+(trialIntent?'#trial':''));
}
window.addEventListener('focus',()=>{if((authorizing||!manage.hidden&&login.hidden||!subscription.hidden)&&!busy&&!trialBusy)void action('status');});
chrome.storage.onChanged.addListener((changes,area)=>{
  if(area==='local'&&changes.swordlabAccountCredential){
    const change=changes.swordlabAccountCredential;
    if(change.oldValue?.user?.id!==change.newValue?.user?.id)hideBilling();
    if(!busy&&(Boolean(change.oldValue?.onlineLeaseBlocked)!==Boolean(change.newValue?.onlineLeaseBlocked)||Boolean(change.oldValue?.token)!==Boolean(change.newValue?.token)))void action('status');
  }
});
