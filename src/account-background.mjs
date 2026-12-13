import {createAccountClient,accountErrorCode} from './account-client.mjs';
const baseUrl=tab=>tab?.url?.split('#')[0];
const getTab=async(browser,id)=>{try{return await browser.tabs.get(id);}catch{return null;}};

// This runs after background code exchange, even if the original account page
// was closed or the worker was suspended during registration.
export async function finishAccountTab(browser,outcome,callbackUrl){
  const {flow,result,error}=outcome;
  const accountUrl=browser.runtime.getURL('src/account.html');
  const libraryUrl=browser.runtime.getURL('src/library.html');
  const authTab=await getTab(browser,flow.tabId);
  // Do not navigate or close a tab the user has since repurposed.
  if(authTab?.url!==callbackUrl||authTab.pendingUrl&&authTab.pendingUrl!==callbackUrl)return;
  const signedIn=result?.state==='signed-in'&&!error;
  if(signedIn&&flow.trialIntent){
    await browser.tabs.update(authTab.id,{active:true,url:accountUrl+'#trial'});
  }else if(signedIn){
    const library=(await browser.tabs.query({windowId:authTab.windowId})).find(tab=>baseUrl(tab)===libraryUrl&&tab.id!==authTab.id);
    if(library){
      await browser.tabs.update(library.id,{active:true,url:libraryUrl+'#signed-in'});
      const current=await getTab(browser,authTab.id);
      if(current?.url===callbackUrl&&(!current.pendingUrl||current.pendingUrl===callbackUrl))await browser.tabs.remove(authTab.id);
    }else await browser.tabs.update(authTab.id,{active:true,url:libraryUrl+'#signed-in'});
  }else{
    const code=accountErrorCode({code:error});
    await browser.tabs.update(authTab.id,{active:true,url:accountUrl+'#'+(flow.trialIntent?'trial&':'')+'login-error='+code});
  }
  const source=await getTab(browser,flow.sourceTabId);
  if(source?.id!==authTab.id&&source?.windowId===authTab.windowId&&baseUrl(source)===accountUrl&&(!source.pendingUrl||baseUrl({url:source.pendingUrl})===accountUrl)){
    await browser.tabs.remove(source.id);
  }
}
export function installAccountBackground(browser=chrome,onLogin=()=>{},fetcher=fetch,waitUntilReady=()=>Promise.resolve(),client=createAccountClient(browser,fetcher)){
  browser.runtime.onMessage.addListener((message,sender,reply)=>{
    if(message?.namespace!=='swordlab-account')return false;
    // Only bundled extension pages may request an account operation.
    if(sender.id!==browser.runtime.id||!sender.url?.startsWith(browser.runtime.getURL('src/')))return false;
    const method={status:'status','retry-status':'retryStatus','local-status':'localStatus',login:'signIn',logout:'signOut','billing-config':'billingConfig','billing-status':'billingStatus'}[message.type];
    if(!method)return false;
    if(method==='retryStatus'&&sender.url.split('#')[0]!==browser.runtime.getURL('src/account.html'))return false;
    if(method==='billingStatus'&&(sender.url.split('#')[0]!==browser.runtime.getURL('src/account.html')||typeof message.expectedUserId!=='string'||!message.expectedUserId))return false;
    Promise.resolve().then(waitUntilReady).then(()=>client[method](method==='billingStatus'?message.expectedUserId:method==='signIn'?{...sender.tab,url:sender.url}:sender.tab)).then(value=>reply({ok:true,...value}),error=>reply({ok:false,error:accountErrorCode(error)}));
    return true;
  });
  browser.tabs?.onUpdated?.addListener((tabId,changes,tab)=>{
    const url=changes.url||(changes.status==='complete'?tab?.url:null);
    if(!url?.startsWith('https://swordlab.dev/account/?')||!url.includes('#orna-callback='))return;
    void Promise.resolve().then(waitUntilReady).then(()=>client.completeSignIn(tabId,url)).then(async outcome=>{
      if(!outcome)return;
      if(outcome.result?.state==='signed-in'&&!outcome.error)onLogin();
      await finishAccountTab(browser,outcome,url);
    }).catch(()=>{});
  });
  browser.tabs?.onRemoved?.addListener(tabId=>{void Promise.resolve().then(waitUntilReady).then(()=>client.cancelSignIn(tabId)).catch(()=>{});});
}
