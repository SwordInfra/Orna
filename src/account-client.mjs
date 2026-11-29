// Only the background worker owns credentials. Reading records never enter this module.
export const ACCOUNT_KEY='swordlabAccountCredential';
const ORIGIN='https://swordlab.dev';
const API=ORIGIN+'/api/weblibrary/v1/account/';
const pattern=/^[A-Za-z0-9_-]{43}$/;
const base64url=bytes=>btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
const random=()=>base64url(crypto.getRandomValues(new Uint8Array(32)));
export async function createAuthorization(clientId,redirect){
  const state=random(),verifier=random();
  const challenge=base64url(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier))));
  const url=new URL(ORIGIN+'/account/');
  for(const [key,value] of Object.entries({client_id:clientId,redirect_uri:redirect,state,code_challenge:challenge,code_challenge_method:'S256'}))url.searchParams.set(key,value);
  return {url:url.href,state,verifier,redirect,clientId};
}
export function parseCallback(value,auth){
  const url=new URL(value),expected=new URL(auth.redirect);
  if(url.origin!==expected.origin||url.pathname!==expected.pathname||url.hash||url.username||url.password||
     url.searchParams.getAll('state').length!==1||url.searchParams.get('state')!==auth.state||
     url.searchParams.getAll('code').length!==1||!pattern.test(url.searchParams.get('code')||'')||url.searchParams.has('error'))throw new Error('Invalid authorization callback');
  return url.searchParams.get('code');
}
export function createAccountClient(browser,fetcher=fetch){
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
    return fetcher(API+path,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body),credentials:'omit',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15000)});
  }
  async function status(){
    const saved=await serial(credential);
    if(!saved)return {state:'signed-out'};
    try{
      const response=await request('me',{token:saved.token});
      if(response.status===401){
        // A concurrently completed sign-in must not be cleared by a stale response.
        await serial(async()=>{if((await credential())?.token===saved.token)await storage.remove(ACCOUNT_KEY);});
        return {state:'signed-out'};
      }
      if(!response.ok)return {state:'unavailable'};
      const {user}=await response.json();
      if(!user||typeof user.id!=='string'||typeof user.name!=='string'||typeof user.email!=='string')return {state:'unavailable'};
      if((await serial(credential))?.token!==saved.token)return {state:'signed-out'};
      return {state:'signed-in',user:{id:user.id,name:user.name,email:user.email}};
    }catch{return {state:'unavailable'};}
  }
  function signIn(){
    if(pending)return pending;
    const current=++generation;
    pending=(async()=>{
      const auth=await createAuthorization(browser.runtime.id,browser.identity.getRedirectURL('swordlab'));
      const callback=await browser.identity.launchWebAuthFlow({url:auth.url,interactive:true});
      const code=parseCallback(callback,auth);
      const response=await request('token',{body:{client_id:auth.clientId,redirect_uri:auth.redirect,code,code_verifier:auth.verifier}});
      if(!response.ok)throw new Error('Authorization failed');
      const data=await response.json();
      if(data.token_type!=='Bearer'||!pattern.test(data.access_token||'')||!Number.isFinite(data.expires_at)||data.expires_at<=Date.now())throw new Error('Invalid credential');
      const result=await serial(async()=>{
        if(current!==generation)return {accepted:false};
        const previous=await credential();
        await storage.set({[ACCOUNT_KEY]:{token:data.access_token,expiresAt:data.expires_at}});
        return {accepted:true,previous};
      });
      if(!result.accepted){await request('logout',{token:data.access_token,body:{}}).catch(()=>{});return {state:'signed-out'};}
      const {previous}=result;
      if(previous&&previous.token!==data.access_token)await request('logout',{token:previous.token,body:{}}).catch(()=>{});
      return status();
    })().finally(()=>{pending=null;});
    return pending;
  }
  async function signOut(){
    generation++;
    const saved=await serial(async()=>{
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
