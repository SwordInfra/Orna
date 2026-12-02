// Only the background worker owns credentials. Reading records never enter this module.
export const ACCOUNT_KEY='swordlabAccountCredential';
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
export async function createAuthorization(clientId,redirect,{fragment=false}={}){
  const state=random(),verifier=random();
  const challenge=base64url(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier))));
  const url=new URL(ORIGIN+'/account/');
  for(const [key,value] of Object.entries({client_id:clientId,redirect_uri:redirect,state,code_challenge:challenge,code_challenge_method:'S256'}))url.searchParams.set(key,value);
  return {url:url.href,state,verifier,redirect,clientId,...(fragment?{fragment:true}:{})};
}
export function parseCallback(value,auth){
  const url=new URL(value),expected=new URL(auth.redirect);
  const params=auth.fragment?new URLSearchParams(url.hash.slice(1)):url.searchParams;
  if(url.origin!==expected.origin||url.pathname!==expected.pathname||(auth.fragment?url.search: url.hash)||url.username||url.password||
     params.getAll('state').length!==1||params.get('state')!==auth.state||
     params.getAll('code').length!==1||!pattern.test(params.get('code')||'')||params.has('error'))throw new Error('Invalid authorization callback');
  return params.get('code');
}
export function createAccountClient(browser,fetcher=fetch,{tabAuth=null,onLogin=()=>{}}={}){
  const storage=browser.storage.local;
  let pending=null, generation=0, storageQueue=Promise.resolve();
  const serial=task=>{
    const next=storageQueue.then(task,task);
    storageQueue=next.catch(()=>{});
    return next;
  };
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
    if(!saved)return {state:tabAuth&&await serial(()=>tabAuth.get())?'authorizing':'signed-out'};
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
  async function exchange(auth,callback,accept,isCurrent=()=>true){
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
    const resultStatus=await status();
    if(resultStatus.state==='signed-out'&&isCurrent())throw accountError('invalid_grant');
    return resultStatus;
  }
  let callbackQueue=Promise.resolve();
  function completeTab(id,callback){
    const next=callbackQueue.then(async()=>{
      const flow=await serial(()=>tabAuth.get());
      if(!flow||flow.tabId!==id||flow.tab.url!==callback)return;
      try{
        const result=await exchange(flow.auth,callback,async()=>{
          const latest=await tabAuth.get();
          if(!latest||latest.tabId!==id||latest.tab.url!==callback||latest.auth.state!==flow.auth.state)return false;
          return tabAuth.clear(flow);
        });
        if(result.state==='signed-in'){onLogin();await tabAuth.finish(flow).catch(()=>{});}
      }catch{await serial(()=>tabAuth.clear(flow)).catch(()=>{});}
    });
    callbackQueue=next.catch(()=>{});
    return next;
  }
  if(tabAuth)tabAuth.watch(completeTab,id=>serial(async()=>{
    const flow=await tabAuth.get();
    if(flow?.tabId===id)await tabAuth.clear(flow);
  }),()=>serial(()=>tabAuth.get()));
  function signIn({tabId}={}){
    if(pending)return pending;
    const current=++generation;
    pending=(async()=>{
      if(tabAuth){
        const auth=await createAuthorization(tabAuth.clientId,tabAuth.redirect,{fragment:tabAuth.fragment});
        return serial(async()=>{
          if(current!==generation)return {state:'signed-out'};
          await tabAuth.start(auth,tabId);
          return {state:'authorizing'};
        });
      }
      if (!browser.identity?.getRedirectURL || !browser.identity?.launchWebAuthFlow) throw accountError('authorization_failed');
      const auth=await createAuthorization(browser.runtime.id,browser.identity.getRedirectURL('swordlab'));
      let callback;
      try{callback=await browser.identity.launchWebAuthFlow({url:auth.url,interactive:true});}
      catch(error){throw accountError(/user did not approve|user (?:cancelled|canceled|closed)/i.test(error?.message||'')?'authorization_cancelled':'authorization_failed');}
      if(!callback)throw accountError('authorization_cancelled');
      return exchange(auth,callback,()=>current===generation,()=>current===generation);
    })().finally(()=>{pending=null;});
    return pending;
  }
  async function signOut(){
    generation++;
    const saved=await serial(async()=>{
      if(tabAuth)await tabAuth.cancel();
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
  return {status,localStatus,signIn,signOut};
}
