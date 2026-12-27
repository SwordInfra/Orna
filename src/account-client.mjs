import {withAccountEpochLock} from './account-epoch-lock.mjs';
// Only the background worker owns credentials. Reading records never enter this module.
export const ACCOUNT_KEY='swordlabAccountCredential';
// Changes only on actual sign-in, sign-out or confirmed revocation, never
// on token rotation. Invalidates stale guest and account access handles.
export const ACCOUNT_EPOCH_KEY='ornaAccountAccessEpoch';
export const REVOCATIONS_KEY='ornaPendingDeviceRevocations';
export const ACCOUNT_AUTH_KEY='swordlabAccountAuthorization';
export const ACCOUNT_BADGE_KEY='ornaAccountBadge';
const AUTH_TTL=2*60*60*1000;
const ORIGIN='https://swordlab.dev';
const API=ORIGIN+'/api/orna/v1/account/';
const pattern=/^[A-Za-z0-9_-]{43}$/;
const base64url=bytes=>btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
const validToken=value=>typeof value==='string'&&pattern.test(value);
export const credentialIdentity=c=>c?.scope||(validToken(c?.token)?c.token:null);
export const sameCredential=(a,b)=>Boolean(credentialIdentity(a)&&credentialIdentity(b)&&(credentialIdentity(a)===credentialIdentity(b)||(!a.scope||!b.scope)&&a.token===b.token));
export async function credentialScope(c){
  if(!credentialIdentity(c))return null;
  if(c.scope)return c.scope;
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(c.token));
  return btoa(String.fromCharCode(...new Uint8Array(hash)));
}
export const storedCredential=c=>validToken(c?.token)&&Number.isFinite(c.expiresAt)?c:null;
export const cloudCredential=c=>{const value=storedCredential(c);return value&&(value.refreshToken||value.renewal||value.expiresAt>Date.now())?value:null;};
const validUser=u=>typeof u?.id==='string'&&Boolean(u.id)&&typeof u.name==='string'&&typeof u.email==='string';
const random=()=>base64url(crypto.getRandomValues(new Uint8Array(32)));
const errorCodes=new Set(['access_redirect','access_denied','invalid_grant','service_unavailable','network_error','invalid_response','authorization_cancelled','authorization_failed','invalid_callback','storage_error','rate_limited','device_limit_reached','device_session_required','orna_activation_required','billing_unavailable','trial_ineligible']);
export const accountErrorCode=error=>errorCodes.has(error?.code)?error.code:'authorization_failed';
const accountError=code=>Object.assign(new Error(code),{code});
async function readJSON(response){
  try{return await response.json();}catch{throw accountError('invalid_response');}
}
async function responseError(response){
  if(response.status===409){try{const code=(await response.json())?.error;if(code==='device_limit_reached'||code==='device_session_required')return accountError(code);}catch{}}
  if(response.status===403){try{const data=await response.clone().json();if(data?.error==='orna_activation_required'&&data.schema_version===1)return accountError('orna_activation_required');}catch{}}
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
export function createAccountClient(browser,fetcher=fetch,{locks=globalThis.navigator?.locks}={}){
  const raw=browser.storage.local;
  // A credential transition must wait for an in-flight scoped operation.
  // Unit tests of the legacy client may omit locks; the routed library
  // itself requires Web Locks and cannot open without them.
  const credentialKeys=keys=>keys.includes(ACCOUNT_KEY)||keys.includes(ACCOUNT_EPOCH_KEY);
  const write=(keys,run)=>locks&&credentialKeys(keys)?withAccountEpochLock(locks,'exclusive',run):run();
  const storage={
    get:keys=>raw.get(keys),
    set:patch=>write(Object.keys(patch),()=>raw.set(patch)),
    remove:keys=>write(Array.isArray(keys)?keys:[keys],()=>raw.remove(keys))
  };
  const session=browser.storage.session;
  let pending=null, storageQueue=Promise.resolve(), renewing=null, revoking=null,heartbeating=null;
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
    return storedCredential((await storage.get(ACCOUNT_KEY))[ACCOUNT_KEY]);
  }
  async function request(path,{token,body,timeout=15000}={}){
    const headers={};
    if(token)headers.Authorization='Bearer '+token;
    if(body!==undefined)headers['Content-Type']='application/json';
    let response;
    try{response=await fetcher(path.startsWith('/')?ORIGIN+path:API+path,{method:body===undefined?'GET':'POST',headers,body:body===undefined?undefined:JSON.stringify(body),credentials:'omit',cache:'no-store',redirect:'manual',signal:AbortSignal.timeout(timeout)});}
    catch{throw accountError('network_error');}
    // Never follow redirects or send a credential to another origin.
    if(response.type==='opaqueredirect'||(response.status>=300&&response.status<400))throw accountError('access_redirect');
    return response;
  }
  function decode(data,previous){
    if(data?.token_type!=='Bearer'||!validToken(data.access_token)||!Number.isFinite(data.expires_at))throw accountError('invalid_response');
    if(!data.refresh_token&&!previous?.refreshToken)return {token:data.access_token,expiresAt:data.expires_at};
    if(!validToken(data.refresh_token)||typeof data.device_id!=='string'||!data.device_id||!validUser(data.user)||
      previous?.deviceId&&previous.deviceId!==data.device_id||previous?.user&&previous.user.id!==data.user.id)throw accountError('invalid_response');
    return {token:data.access_token,expiresAt:data.expires_at,refreshToken:data.refresh_token,deviceId:data.device_id,user:data.user,scope:previous?.scope||'device:'+data.device_id};
  }
  async function removeCredential(){
    await storage.remove(ACCOUNT_KEY);
    await session?.remove(ACCOUNT_BADGE_KEY).catch(()=>{});
  }
  async function clearCredential(){
    await storage.set({[ACCOUNT_KEY]:{signedOut:true},[ACCOUNT_EPOCH_KEY]:random()});
    await removeCredential();
  }
  async function enqueueRevocation(c,{clear=false}={}){
    if(!c){if(clear)await clearCredential();return;}
    const tokens=[c.refreshToken,c.renewal?.next_refresh_token].filter(validToken);
    const items=tokens.length?tokens.map(refreshToken=>({refreshToken})): [{token:c.token}];
    if(c.renewal&&!c.refreshToken)items.push({token:c.token});
    const old=(await storage.get(REVOCATIONS_KEY))[REVOCATIONS_KEY]||[];
    const queue=[...new Map([...old,...items].map(item=>[item.refreshToken||item.token,item])).values()];
    await storage.set({[REVOCATIONS_KEY]:queue,...(clear?{[ACCOUNT_KEY]:{signedOut:true},[ACCOUNT_EPOCH_KEY]:random()}:{})});
    if(clear)await removeCredential();
  }
  function drainRevocations(){
    if(revoking)return revoking;
    revoking=(async()=>{
      const items=(await storage.get(REVOCATIONS_KEY))[REVOCATIONS_KEY]||[];
      for(const item of items){
        try{
          const r=await request('logout',item.refreshToken?{body:{client_id:browser.runtime.id,refresh_token:item.refreshToken}}:{token:item.token,body:{}});
          if(!r.ok)continue;
          await serial(async()=>{
            const queue=((await storage.get(REVOCATIONS_KEY))[REVOCATIONS_KEY]||[]).filter(i=>(i.refreshToken||i.token)!==(item.refreshToken||item.token));
            if(queue.length)await storage.set({[REVOCATIONS_KEY]:queue});else await storage.remove(REVOCATIONS_KEY);
          });
        }catch{}
      }
      return !((await storage.get(REVOCATIONS_KEY))[REVOCATIONS_KEY]||[]).length;
    })().finally(()=>{revoking=null;});
    return revoking;
  }
  async function setActivationBlocked(expected){
    await serial(async()=>{
      const latest=await credential();
      if(sameCredential(latest,expected)&&!latest.activationRequired)await storage.set({[ACCOUNT_KEY]:{...latest,activationRequired:true}});
    });
  }
  async function sessionError(response,expected){
    const error=await responseError(response);
    if(error.code==='orna_activation_required')await setActivationBlocked(expected);
    return error;
  }
  const checkActivation=(c,retry)=>{if(c?.activationRequired&&!retry)throw accountError('orna_activation_required');};
  async function ensureAccess({expected,force=false,upgrade=false,retry=false}={}){
    // One shared renewal per active session. Wait for a concurrent renewal,
    // then recheck the original identity before using its result.
    if(renewing){await renewing;const c=await serial(credential);checkActivation(c,retry);return c&&(!expected||sameCredential(c,expected))&&c.expiresAt>Date.now()?c:null;}
    const operation=(async()=>{
      let c=await serial(credential);
      if(!c||expected&&!sameCredential(c,expected))return null;
      checkActivation(c,retry);
      if(!c.refreshToken&&!upgrade&&!c.renewal&&c.expiresAt>Date.now())return c;
      if(c.refreshToken&&!force&&!c.renewal&&c.expiresAt>Date.now()+30000)return c;
      if(!c.refreshToken&&!c.renewal&&c.expiresAt<=Date.now())throw accountError('invalid_grant');
      for(let attempt=0;attempt<2;attempt++){
        const old=c;
        c=await serial(async()=>{
          const current=await credential();
          if(!sameCredential(current,old))return null;
          checkActivation(current,retry);
          if(current.renewal)return current;
          const next={...current,scope:await credentialScope(current),renewal:{client_id:browser.runtime.id,next_access_token:random(),next_refresh_token:random()}};
          await storage.set({[ACCOUNT_KEY]:next});return next;
        });
        if(!c)return null;
        const path=c.refreshToken?'refresh':'upgrade';
        const response=await request(path,{...(c.refreshToken?{}:{token:c.token}),body:{...c.renewal,...(c.refreshToken?{refresh_token:c.refreshToken}:{})}});
        if(!response.ok){
          if(response.status===400&&(await readJSON(response))?.error==='invalid_grant'){
            await serial(async()=>{if(sameCredential(await credential(),c))await clearCredential();});
            throw accountError('invalid_grant');
          }
          throw await sessionError(response,c);
        }
        const data=await readJSON(response);
        if(data.access_token!==c.renewal.next_access_token||data.refresh_token!==c.renewal.next_refresh_token)throw accountError('invalid_response');
        const next=decode(data,c);
        const saved=await serial(async()=>{
          const latest=await credential();
          if(!sameCredential(latest,c)){await enqueueRevocation(next);return false;}
          if(latest.activationRequired)next.activationRequired=true;
          await storage.set({[ACCOUNT_KEY]:next});return true;
        });
        if(!saved){void drainRevocations();return null;}
        c=next;
        checkActivation(c,retry);
        if(c.expiresAt>Date.now())return c;
      }
      throw accountError('service_unavailable');
    })();
    renewing=operation;
    try{return await operation;}finally{if(renewing===operation)renewing=null;}
  }
  async function maintain(){
    await drainRevocations();
    try{return await ensureAccess({upgrade:true});}catch{return null;}
  }
  async function setLeaseBlocked(expected,blocked){
    await serial(async()=>{
      const latest=await credential();
      if(!sameCredential(latest,expected)||Boolean(latest.onlineLeaseBlocked)===blocked)return;
      const next={...latest};
      if(blocked)next.onlineLeaseBlocked=true;else delete next.onlineLeaseBlocked;
      await storage.set({[ACCOUNT_KEY]:next});
    });
  }
  function heartbeat(){
    if(heartbeating)return heartbeating;
    heartbeating=(async()=>{
      const saved=await serial(credential);
      if(!saved)return null;
      try{
        let c=await ensureAccess({expected:saved,upgrade:true});
        if(!c)return null;
        let response=await request('heartbeat',{token:c.token,body:{}});
        if(response.status===401&&c.refreshToken){
          const latest=await serial(credential);
          c=await ensureAccess({expected:c,force:latest?.token===c.token});
          if(!c)return null;
          response=await request('heartbeat',{token:c.token,body:{}});
        }
        // Old website versions have no heartbeat endpoint; credentials remain usable.
        if(response.status===404){await setLeaseBlocked(c,false);return c;}
        if(response.status===401&&!c.refreshToken){
          await serial(async()=>{if(sameCredential(await credential(),c))await clearCredential();});
          return null;
        }
        if(!response.ok)throw await sessionError(response,c);
        await setLeaseBlocked(c,false);
        return c;
      }catch(error){
        if(error?.code==='device_limit_reached')await setLeaseBlocked(saved,true);
        return null;
      }
    })().finally(()=>{heartbeating=null;});
    return heartbeating;
  }
  async function authorizedFetch(url,options,expected){
    if(!String(url).startsWith(ORIGIN+'/api/orna/v1/'))throw accountError('access_denied');
    let c;
    try{c=await ensureAccess({expected});}catch(error){const latest=await serial(credential);if(error.code!=='orna_activation_required'&&!latest?.activationRequired&&!latest?.refreshToken&&latest?.expiresAt>Date.now()&&sameCredential(latest,expected))c=latest;else throw error;}
    if(!c||!sameCredential(c,expected))throw accountError('access_denied');
    const send=async value=>{
      const latest=await serial(credential);
      if(!sameCredential(latest,value))throw accountError('access_denied');
      checkActivation(latest,false);
      options.signal?.throwIfAborted();
      const headers={...options.headers,Authorization:'Bearer '+value.token};
      return fetcher(url,{...options,headers});
    };
    let response=await send(c);
    if(response.status===401&&c.refreshToken){
      const current=await serial(credential);
      const next=await ensureAccess({expected,force:current?.token===c.token});
      if(!next||!sameCredential(next,expected))throw accountError('access_denied');
      response=await send(next);
    }
    if(response.status===403){const error=await sessionError(response,c);if(error.code==='orna_activation_required')throw error;}
    if(response.status===409){try{if((await response.clone().json())?.error==='device_limit_reached')await setLeaseBlocked(c,true);}catch{}}
    const latest=await serial(credential);
    if(!sameCredential(latest,expected)||response.status===401&&c.refreshToken)throw accountError('access_denied');
    checkActivation(latest,false);
    return response;
  }
  async function billingConfig(){
    try{
      const r=await request('/api/products/orna/billing/v1/config',{timeout:3000});
      return {enabled:r.ok&&(await readJSON(r))?.enabled===true};
    }catch{return {enabled:false};}
  }
  function billingView(data){
    if(data?.schema_version!==1||!['free','plus','pro'].includes(data.effective_plan)||
      !['free','trial','subscription','admin_grant'].includes(data.source)||
      typeof data.eligible!=='boolean'||!['not_started','pending','active','expired'].includes(data.trial?.status))throw accountError('invalid_response');
    return {enabled:true,effective_plan:data.effective_plan,source:data.source,eligible:data.eligible,
      trial:{status:data.trial.status,ends_at:Number.isSafeInteger(data.trial.ends_at)?data.trial.ends_at:null},
      ends_at:data.source==='trial'?data.trial.ends_at:data.source==='subscription'?data.subscription?.period_end_at:data.source==='admin_grant'?data.admin_grant?.ends_at:null};
  }
  async function trialRequest(expected){
    const response=await authorizedFetch(ORIGIN+'/api/orna/v1/billing/trial',{
      method:'GET',credentials:'omit',cache:'no-store',
      redirect:'manual',signal:AbortSignal.timeout(15000)},expected);
    if(response.status===404)return {enabled:false};
    if(!response.ok)throw await responseError(response);
    return billingView(await readJSON(response));
  }
  // Decoration only. Reuse the account page's existing verified response,
  // without granting access or putting credentials in the session cache.
  let badgeGeneration=0;
  async function billingStatus(expectedUserId){
    const saved=await serial(credential);
    checkActivation(saved,false);
    const matches=expectedUserId===undefined||saved?.user?.id===expectedUserId;
    const generation=matches?++badgeGeneration:null;
    let result;
    try{
      if(!(await billingConfig()).enabled)return {enabled:false};
      if(!matches)throw accountError('access_denied');
      if(!saved)return {enabled:true,signed_out:true};
      result=await trialRequest(saved);
      return result;
    }finally{
      if(session&&matches&&saved?.user?.id)await serial(async()=>{
        const current=await credential();
        if(generation!==badgeGeneration||!sameCredential(saved,current)||current.user?.id!==saved.user.id)return;
        const plan=result?.effective_plan,expiresAt=result?.ends_at;
        if(!['plus','pro'].includes(plan)||result.source==='free'||(result.source==='trial'&&result.trial.status!=='active')||
          !Number.isSafeInteger(expiresAt)||expiresAt<=Date.now())return session.remove(ACCOUNT_BADGE_KEY);
        await session.set({[ACCOUNT_BADGE_KEY]:{userId:saved.user.id,scope:await credentialScope(current),plan,expiresAt}});
      }).catch(()=>{}); // A display-cache failure must not break the account page.
    }
  }
  const blockedStatus=c=>({state:'activation-required',...(validUser(c?.user)?{user:c.user}:{}),error:'orna_activation_required'});
  async function status(retry=false){
    const saved=await serial(credential);
    if(!saved)return {state:await serial(authorization)?'authorizing':'signed-out'};
    if(saved.activationRequired&&retry!==true)return blockedStatus(saved);
    try{
      const c=await ensureAccess({expected:saved,upgrade:retry===true&&saved.activationRequired===true,retry:retry===true});
      if(!c)return {state:'signed-out'};
      let response=await request('me',{token:c.token});
      if(response.status===401&&c.refreshToken){
        const next=await ensureAccess({expected:c,force:true,retry:retry===true});
        if(!next)return {state:'signed-out'};
        response=await request('me',{token:next.token});
      }
      if(response.status===401&&!c.refreshToken){
        await serial(async()=>{if(sameCredential(await credential(),c))await clearCredential();});
        return {state:'signed-out'};
      }
      if(!response.ok)throw await sessionError(response,c);
      await setLeaseBlocked(c,false);
      const {user}=await readJSON(response)||{};
      if(!validUser(user)||c.user&&c.user.id!==user.id)throw accountError('invalid_response');
      return await serial(async()=>{
        const latest=await credential();if(!sameCredential(latest,c))return {state:'signed-out'};
        if(latest.activationRequired&&retry!==true)return blockedStatus(latest);
        if(latest.activationRequired||JSON.stringify(latest.user)!==JSON.stringify(user)){
          const next={...latest,user};delete next.activationRequired;
          await storage.set({[ACCOUNT_KEY]:next});
        }
        return {state:'signed-in',user};
      });
    }catch(error){
      if(error?.code==='device_limit_reached')await setLeaseBlocked(saved,true);
      const latest=await serial(credential);
      if(!sameCredential(latest,saved))return {state:'signed-out'};
      if(latest.activationRequired)return blockedStatus(latest);
      if(validUser(latest.user))return {state:'signed-in',user:latest.user,offline:true,error:accountErrorCode(error)};
      return {state:'unavailable',error:accountErrorCode(error)};
    }
  }
  async function exchange(auth,callback,accept){
    let code;try{code=parseCallback(callback,auth);}catch{throw accountError('invalid_callback');}
    const response=await request('token',{body:{client_id:auth.clientId,redirect_uri:auth.redirect,code,code_verifier:auth.verifier,session_version:2}});
    if(!response.ok){if(response.status===400&&(await readJSON(response))?.error==='invalid_grant')throw accountError('invalid_grant');throw await responseError(response);}
    const data=await readJSON(response);
    const next=decode(data);if(next.expiresAt<=Date.now())throw accountError('invalid_response');
    const result=await serial(async()=>{
      if(!await accept())return {accepted:false};
      const previous=await credential();
      await storage.set({[ACCOUNT_KEY]:next,[ACCOUNT_EPOCH_KEY]:random()});
      return {accepted:true,previous};
    }).catch(()=>{throw accountError('storage_error');});
    if(!result.accepted){await serial(()=>enqueueRevocation(next));await drainRevocations();return {state:'signed-out'};}
    const {previous}=result;
    if(previous&&!sameCredential(previous,next)){await serial(()=>enqueueRevocation(previous));void drainRevocations();}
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
        const trialIntent=sourceTab.url===browser.runtime.getURL?.('src/account.html')+'#trial';
        await session.set({[ACCOUNT_AUTH_KEY]:{auth,tabId:tab.id,sourceTabId:sourceTab.id,windowId:sourceTab.windowId,expiresAt:Date.now()+AUTH_TTL,...(trialIntent?{trialIntent:true}:{})}});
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
        if(result.state==='unavailable'||result.state==='activation-required')error=result.error||'authorization_failed';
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
    await serial(async()=>{
      await session?.remove(ACCOUNT_AUTH_KEY);
      await enqueueRevocation(await credential(),{clear:true});
    });
    return {state:'signed-out',revoked:await drainRevocations()};
  }
  const localStatus=()=>serial(async()=>{
    const c=await credential();
    if(!c)return {state:'signed-out'};
    const state='signed-in';
    if(c.activationRequired||c.onlineLeaseBlocked)return {state,error:c.activationRequired?'orna_activation_required':'device_limit_reached'};
    const name=validUser(c.user)?c.user.name.trim():'';
    if(!name||name.includes('@')||name.includes(c.token)||c.refreshToken&&name.includes(c.refreshToken))return {state};
    const status={state,displayName:name};
    const badge=(await session?.get(ACCOUNT_BADGE_KEY).catch(()=>null))?.[ACCOUNT_BADGE_KEY];
    if(badge?.userId===c.user.id&&['plus','pro'].includes(badge.plan)&&Number.isSafeInteger(badge.expiresAt)&&
      badge.expiresAt>Date.now()&&badge.scope===await credentialScope(c)){
      status.plan=badge.plan;
      status.planExpiresAt=badge.expiresAt;
    }
    return status;
  });
  return {status,retryStatus:()=>status(true),localStatus,signIn,signOut,completeSignIn,cancelSignIn,ensureAccess,maintain,heartbeat,authorizedFetch,billingConfig,billingStatus};
}
