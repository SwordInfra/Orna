// Safari has no identity API. The consent tab and PKCE transaction belong to
// this browser session, not to a persistent extension credential or native app.
export const SAFARI_CLIENT='orna-safari';
export const SAFARI_REDIRECT='https://swordlab.dev/account/orna-safari-callback/';
export const SAFARI_AUTH_KEY='safariAccountAuthorization';
const MAX_AGE=10*60*1000;
const token=/^[A-Za-z0-9_-]{43}$/;

function callbackUrl(value){
  try{
    const u=new URL(value);
    return u.origin+u.pathname===SAFARI_REDIRECT&&!u.username&&!u.password;
  }catch{return false;}
}
export function createSafariAuthFlow(api,{now=Date.now}={}){
  const storage=api.storage.session;
  const remove=()=>storage.remove(SAFARI_AUTH_KEY);
  const raw=async()=>storage&&(await storage.get(SAFARI_AUTH_KEY))[SAFARI_AUTH_KEY];
  async function get(){
    const flow=await raw();
    if(!flow)return null;
    if(!Number.isInteger(flow.tabId)||!Number.isFinite(flow.expiresAt)||flow.expiresAt<=now()||
       flow.auth?.clientId!==SAFARI_CLIENT||flow.auth?.redirect!==SAFARI_REDIRECT||flow.auth?.fragment!==true||
       !token.test(flow.auth?.state||'')||!token.test(flow.auth?.verifier||'')){
      await remove();return null;
    }
    let tab;
    try{tab=await api.tabs.get(flow.tabId);}catch{await remove();return null;}
    if(tab?.id!==flow.tabId){await remove();return null;}
    return {...flow,tab};
  }
  async function start(auth,originTabId){
    if(!storage)throw Error('Safari session storage is unavailable');
    const existing=await get();
    if(existing){await api.tabs.update(existing.tabId,{active:true});return;}
    const tab=await api.tabs.create({url:'about:blank',active:true});
    if(!Number.isInteger(tab?.id))throw Error('Safari consent tab unavailable');
    try{
      await storage.set({[SAFARI_AUTH_KEY]:{tabId:tab.id,...(Number.isInteger(originTabId)?{originTabId}:{}),auth,expiresAt:now()+MAX_AGE}});
      await api.tabs.update(tab.id,{url:auth.url,active:true});
    }catch(error){
      await remove().catch(()=>{});
      await api.tabs.remove(tab.id).catch(()=>{});
      throw error;
    }
  }
  async function clear(expected){
    const flow=await raw();
    if(!flow||expected&&(flow.tabId!==expected.tabId||flow.auth?.state!==expected.auth.state))return false;
    await remove();return true;
  }
  async function cancel(){
    const flow=await raw();
    if(!flow)return;
    await remove();
    try{
      const tab=await api.tabs.get(flow.tabId);
      // Do not close a tab that the user has navigated away from the flow.
      if(tab.url==='about:blank'||tab.url===flow.auth?.url||callbackUrl(tab.url))await api.tabs.remove(tab.id);
    }catch{/* Already closed. */}
  }
  async function finish(flow){
    const library=api.runtime.getURL('src/library.html');
    const account=api.runtime.getURL('src/account.html');
    const strip=url=>url?.split('#')[0];
    const tabs=await api.tabs.query({});
    const origin=tabs.find(t=>t.id===flow.originTabId&&strip(t.url)===account);
    const consent=tabs.find(t=>t.id===flow.tabId&&callbackUrl(t.url));
    const existing=tabs.find(t=>strip(t.url)===library);
    const destination=existing||origin||consent;
    if(!destination)return;
    // Recheck identity before updating or closing a tab after an asynchronous
    // browser operation; unrelated tabs are never repurposed.
    const current=await api.tabs.get(destination.id);
    if(current.url!==destination.url)return;
    await api.tabs.update(destination.id,{url:library+'#signed-in',active:true});
    if(api.windows?.update&&Number.isInteger(destination.windowId))await api.windows.update(destination.windowId,{focused:true}).catch(()=>{});
    for(const tab of [origin,consent]){
      if(!tab||tab.id===destination.id)continue;
      try{if((await api.tabs.get(tab.id)).url===tab.url)await api.tabs.remove(tab.id);}catch{}
    }
  }
  function watch(onCallback,onClose,recover){
    // Register listeners synchronously when the worker starts. Re-read the
    // session transaction after suspension; the verifier never goes to a page.
    api.tabs.onUpdated?.addListener((id,change,tab)=>{
      const url=change.url||tab?.url;
      if(callbackUrl(url))onCallback(id,url).catch(()=>{});
    });
    api.tabs.onRemoved?.addListener(id=>onClose(id).catch(()=>{}));
    Promise.resolve().then(async()=>{
      const flow=await recover();
      if(flow&&callbackUrl(flow.tab.url))await onCallback(flow.tabId,flow.tab.url);
    }).catch(()=>{});
  }
  return {clientId:SAFARI_CLIENT,redirect:SAFARI_REDIRECT,fragment:true,get,start,clear,cancel,finish,watch};
}
