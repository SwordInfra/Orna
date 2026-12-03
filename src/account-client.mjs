// Only the background worker owns credentials. Reading records never enter this module.
export const ACCOUNT_KEY='swordlabAccountCredential';
export const ACCOUNT_AUTH_KEY='swordlabAccountAuthorization';
const AUTH_TTL=2*60*60*1000;
const ORIGIN='https://swordlab.dev';
const API=ORIGIN+'/api/orna/v1/account/';
const pattern=/^[A-Za-z0-9_-]{43}$/;
const base64url=bytes=>btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
const random=()=>base64url(crypto.getRandomValues(new Uint8Array(32)));
const errorCodes=new Set(['access_redirect','access_denied','invalid_grant','service_unavailable','network_error','invalid_response','authorization_cancelled','authorization_failed','invalid_callback','storage_error','rate_limited']);
export const accountErrorCode=error=>errorCodes.has(error?.code)?error.code:'authorization_failed';
const accountError=code=>Object.assign(new Error(code),{code});
async function readJSON(response){
  try{return await response.json();}catch{throw accountError('invalid_response');}
}
function responseError(response){
  if(response.status===401||response.status===403)return accountError('access_denied');
  if(response.status===429)return accountError('rate_limited');
  if(response.status>=500)return accountError('service_unavailable');
  return accountError('invalid_response');
}
export async function createAuthorization(clientId,redirect){
  const state=random(),verifier=random();
  const challenge=base64url(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier))));
  const url=new URL(ORIGIN+'/account/');
  for(const [key,value] of Object.entries({client_id:clientId,redirect_uri:redirect,state,code_challenge:challenge,code_challenge_method:'S256'}))url.searchParams.set(key,value);
  return {url:url.href,state,verifier,redirect,clientId};
}
export function parseCallback(value,auth){
  const url=new URL(value),expected=new URL(auth.redirect);
  const params=url.searchParams;
  if(url.origin!==expected.origin||url.pathname!==expected.pathname||url.hash||url.username||url.password||
     params.getAll('state').length!==1||params.get('state')!==auth.state||
     params.getAll('code').length!==1||!pattern.test(params.get('code')||'')||params.has('error'))throw new Error('Invalid authorization callback');
  return params.get('code');
}
// A callback must come from the exact initiating account URL, with the
// original query and a single fragment. The server redirect remains bound to PKCE.
export function tabCallback(url,auth){
  const page=new URL(url),expected=new URL(auth.url);
  if(page.origin!==expected.origin||page.pathname!==expected.pathname||page.search!==expected.search||
    page.username||page.password||!page.hash.startsWith('#orna-callback='))throw Error('Invalid account tab callback');
  const callback=decodeURIComponent(page.hash.slice('#orna-callback='.length));
  parseCallback(callback,auth);
  return callback;
}
function isAuthorizationPage(value,auth){
  try{
    const page=new URL(value),expected=new URL(auth.url);
    return page.origin===expected.origin&&page.pathname===expected.pathname&&page.search===expected.search&&!page.username&&!page.password;
  }catch{return false;}
}
export function createAccountClient(browser,fetcher=fetch){
  const storage=browser.storage.local;
  const session=browser.storage.session;
  let pending=null, storageQueue=Promise.resolve();
  const completing=new Set();
  const serial=task=>{
    const next=storageQueue.then(task,task);
    storageQueue=next.catch(()=>{});
    return next;
  };
  async function authorization(){
    const flow=(await session?.get(ACCOUNT_AUTH_KEY))?.[ACCOUNT_AUTH_KEY];
    if(!flow)return null;
    if(flow.expiresAt<=Date.now()){
      await session.remove(ACCOUNT_AUTH_KEY);return null;
    }
    return flow;
  }
  async function credential(){
    const value=(await storage.get(ACCOUNT_KEY))[ACCOUNT_KEY];
    if(!value)return null;
    if(!pattern.test(value.token||'')||!Number.isFinite(value.expiresAt)||value.expiresAt<=Date.now()){
      await storage.remove(ACCOUNT_KEY);return null;
    }
    return value;
  }
  async function request(path,{token,body}={}){
    const headers={};
    if(token)headers.Authorization='Bearer '+token;
    if(body!==undefined)headers['Content-Type']='application/json';
    let response;
    try{response=await fetcher(API+path,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body),credentials:'omit',cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(15000)});}
    catch{throw accountError('network_error');}
    // Never follow redirects or send a credential to another origin.
    if(response.type==='opaqueredirect'||(response.status>=300&&response.status<400))throw accountError('access_redirect');
    return response;
  }
  async function status(){
    const saved=await serial(credential);
    if(!saved)return {state:await serial(authorization)?'authorizing':'signed-out'};
    try{
      const response=await request('me',{token:saved.token});
      if(response.status===401){
        // A concurrently completed sign-in must not be cleared by a stale response.
        await serial(async()=>{if((await credential())?.token===saved.token)await storage.remove(ACCOUNT_KEY);});
        return {state:'signed-out'};
      }
      if(!response.ok)throw responseError(response);
      const {user}=await readJSON(response)||{};
      if(!user||typeof user.id!=='string'||typeof user.name!=='string'||typeof user.email!=='string')throw accountError('invalid_response');
      if((await serial(credential))?.token!==saved.token)return {state:'signed-out'};
      return {state:'signed-in',user:{id:user.id,name:user.name,email:user.email}};
    }catch(error){return {state:'unavailable',error:accountErrorCode(error)};}
  }
  async function exchange(auth,callback,accept){
    let code;try{code=parseCallback(callback,auth);}catch{throw accountError('invalid_callback');}
    const response=await request('token',{body:{client_id:auth.clientId,redirect_uri:auth.redirect,code,code_verifier:auth.verifier}});
    if(!response.ok){if(response.status===400&&(await readJSON(response))?.error==='invalid_grant')throw accountError('invalid_grant');throw responseError(response);}
    const data=await readJSON(response);
    if(data?.token_type!=='Bearer'||!pattern.test(data.access_token||'')||!Number.isFinite(data.expires_at)||data.expires_at<=Date.now())throw accountError('invalid_response');
    const result=await serial(async()=>{
      if(!await accept())return {accepted:false};
      const previous=await credential();
      await storage.set({[ACCOUNT_KEY]:{token:data.access_token,expiresAt:data.expires_at}});
      return {accepted:true,previous};
    }).catch(()=>{throw accountError('storage_error');});
    if(!result.accepted){await request('logout',{token:data.access_token,body:{}}).catch(()=>{});return {state:'signed-out'};}
    const {previous}=result;
    if(previous&&previous.token!==data.access_token)await request('logout',{token:previous.token,body:{}}).catch(()=>{});
    return status();
  }
  function signIn(sourceTab){
    if(pending)return pending;
    pending=serial(async()=>{
      if(!session||!browser.identity?.getRedirectURL||!Number.isInteger(sourceTab?.windowId)||!Number.isInteger(sourceTab?.id))throw accountError('authorization_failed');
      const existing=await authorization();
      if(existing){
        try{
          const tab=await browser.tabs.get(existing.tabId);
          if(tab.windowId===sourceTab.windowId&&isAuthorizationPage(tab.pendingUrl||tab.url,existing.auth)){
            await browser.tabs.update(tab.id,{active:true});
            return {state:'authorizing'};
          }
        }catch{}
        await session.remove(ACCOUNT_AUTH_KEY);
      }
      const auth=await createAuthorization(browser.runtime.id,browser.identity.getRedirectURL('swordlab'));
      const url=new URL(auth.url);url.searchParams.set('transport','tab');auth.url=url.href;
      let tab;
      try{
        // Reserve the tab ID and persist the verifier before navigating. A
        // normal tab stays in the originating browser window and survives
        // service-worker suspension while the user registers or verifies email.
        tab=await browser.tabs.create({windowId:sourceTab.windowId,url:'about:blank',active:true});
        if(!Number.isInteger(tab?.id))throw Error('Missing tab ID');
        await session.set({[ACCOUNT_AUTH_KEY]:{auth,tabId:tab.id,sourceTabId:sourceTab.id,windowId:sourceTab.windowId,expiresAt:Date.now()+AUTH_TTL}});
        await browser.tabs.update(tab.id,{url:auth.url});
        return {state:'authorizing'};
      }catch{
        await session.remove(ACCOUNT_AUTH_KEY).catch(()=>{});
        if(Number.isInteger(tab?.id))await browser.tabs.remove?.(tab.id).catch(()=>{});
        throw accountError('authorization_failed');
      }
    }).finally(()=>{pending=null;});
    return pending;
  }
  async function completeSignIn(tabId,url){
    if(completing.has(tabId))return null;
    completing.add(tabId);
    try{
      const flow=await serial(authorization);
      if(!flow||flow.tabId!==tabId)return null;
      let callback;
      try{
        callback=tabCallback(url,flow.auth);
        const tab=await browser.tabs.get(tabId);
        if(tab.url!==url||tab.pendingUrl&&tab.pendingUrl!==url)return null;
      }catch{return null;}
      const current=async()=>{const latest=await authorization();return latest?.tabId===tabId&&latest.auth.state===flow.auth.state;};
      let result,error;
      try{
        result=await exchange(flow.auth,callback,current);
        if(result.state==='unavailable')error=result.error||'authorization_failed';
        else if(result.state!=='signed-in')error='invalid_grant';
      }catch(err){error=accountErrorCode(err);}
      const accepted=await serial(async()=>{
        if(!await current())return false;
        await session.remove(ACCOUNT_AUTH_KEY);
        return true;
      });
      if(!accepted)return null;
      return {flow,result,error};
    }finally{completing.delete(tabId);}
  }
  async function cancelSignIn(tabId){
    await serial(async()=>{
      const flow=await authorization();
      if(flow?.tabId===tabId)await session.remove(ACCOUNT_AUTH_KEY);
    });
  }
  async function signOut(){
    const saved=await serial(async()=>{
      await session?.remove(ACCOUNT_AUTH_KEY);
      const value=await credential();
      await storage.remove(ACCOUNT_KEY);
      return value;
    });
    if(!saved)return {state:'signed-out'};
    try{
      const response=await request('logout',{token:saved.token,body:{}});
      return {state:'signed-out',revoked:response.ok};
    }catch{return {state:'signed-out',revoked:false};}
  }
  const localStatus=async()=>({state:await serial(credential)?'signed-in':'signed-out'});
  return {status,localStatus,signIn,signOut,completeSignIn,cancelSignIn};
}
