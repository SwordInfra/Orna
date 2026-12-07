import {createHash,createPublicKey} from 'node:crypto';
import assert from 'node:assert/strict';
// Production acceptance uses ordinary verified-account login and the same
// PKCE exchange as Orna. Never grant D1 admin access to a runner or log secrets.
import {createAuthorization,parseCallback} from '../src/account-client.mjs';

const origin='https://swordlab.dev';
// Public identity only. The protected production harness uses disposable
// unpacked profiles; it does not claim to validate signed CRX installation.
export function productionAcceptanceIdentity(env=process.env){
  const id=env.ORNA_CRX_EXTENSION_ID,key=env.ORNA_CRX_PUBLIC_KEY;
  try{
    assert.match(id,/^[a-p]{32}$/);
    assert.equal(typeof key,'string');
    const der=Buffer.from(key,'base64');
    assert.equal(der.toString('base64'),key);
    const publicKey=createPublicKey({key:der,format:'der',type:'spki'});
    assert.equal(publicKey.asymmetricKeyType,'rsa');
    const actual=createHash('sha256').update(der).digest('hex').slice(0,32).replace(/[0-9a-f]/g,c=>String.fromCharCode(97+parseInt(c,16)));
    assert.equal(actual,id);
    return {id,key};
  }catch{throw Error('Invalid or missing production CRX public identity');}
}

export function scenarioSettings(scenario){
  const policies={
    progress:['orna_cloud',false,false,'source'],
    library_storage:['orna_cloud',false,true,'cloud'],
    local_pdf_storage:['orna_cloud',true,false,'source'],
    cloud_upgrade:['orna_cloud',true,true,'cloud'],
    off_upgrade:['off',false,false,'source']
  };
  if(!Object.hasOwn(policies,scenario))throw Error('Unknown acceptance scenario');
  const [sync_mode,sync_local_pdfs,store_online_pdfs,online_pdf_preference]=policies[scenario];
  return {sync_mode,sync_local_pdfs,store_online_pdfs,online_pdf_preference};
}
export function assertScenarioSettings(scenario,settings){
  for(const [key,value] of Object.entries(scenarioSettings(scenario)))assert.equal(settings?.[key],value,'Unexpected scenario setting '+key);
  return settings;
}
const matches=(settings,desired)=>Object.entries(desired).every(([key,value])=>settings[key]===value);
export async function openProductionSession({email,password,clientId,fetcher=fetch,expectedMode='orna_cloud'}){
  if(!['orna_cloud','off','any'].includes(expectedMode))throw Error('Invalid acceptance mode');
  if(!email||!password)throw Error('Configure the dedicated acceptance account secrets');
  let cookie='',token,refreshToken;
  async function request(path,{body,web=false,bearer=false}={}){
    const headers={Origin:origin};
    if(web&&cookie)headers.Cookie=cookie;
    if(bearer&&token)headers.Authorization='Bearer '+token;
    if(body!==undefined)headers['Content-Type']='application/json';
    const res=await fetcher(origin+path,{method:body===undefined?'GET':'POST',headers,
      body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(15000)});
    if(!res.ok)throw Object.assign(Error('Production '+path+' returned HTTP '+res.status),{status:res.status});
    return res;
  }
  async function close(){
    if(token)await request('/api/orna/v1/account/logout',{body:refreshToken?{client_id:clientId,refresh_token:refreshToken}:{},bearer:true}).catch(()=>{});
    if(cookie)await request('/api/auth/sign-out',{body:{},web:true}).catch(()=>{});
  }
  try{
    const login=await request('/api/auth/sign-in/email',{body:{email,password}});
    cookie=login.headers.getSetCookie().map(value=>value.split(';',1)[0]).join('; ');
    if(!cookie)throw Error('Production login did not establish a web session');
    const auth=await createAuthorization(clientId,'https://'+clientId+'.chromiumapp.org/swordlab');
    const query=Object.fromEntries(new URL(auth.url).searchParams);
    const {redirect}=await (await request('/api/account/authorize',{body:query,web:true})).json();
    const code=parseCallback(redirect,auth);
    const result=await (await request('/api/orna/v1/account/token',{body:{client_id:clientId,redirect_uri:auth.redirect,code,code_verifier:auth.verifier,session_version:2}})).json();
    if(!/^[A-Za-z0-9_-]{43}$/.test(result.access_token||'')||!Number.isFinite(result.expires_at)||result.expires_at<=Date.now())throw Error('Invalid production extension credential');
    token=result.access_token;
    if(!/^[A-Za-z0-9_-]{43}$/.test(result.refresh_token||'')||typeof result.device_id!=='string'||!result.device_id||result.token_type!=='Bearer')throw Error('Invalid production device session');
    refreshToken=result.refresh_token;
    const {user}=await (await request('/api/orna/v1/account/me',{bearer:true})).json();
    const settings=await (await request('/api/orna/v1/settings',{bearer:true})).json();
    if(!user?.id||settings.user_id!==user.id||!['orna_cloud','off'].includes(settings.sync_mode)||(expectedMode!=='any'&&settings.sync_mode!==expectedMode))throw Error('Acceptance account must be verified and already use '+expectedMode);
    function validated(cfg){
      if(cfg.user_id!==user.id||!['orna_cloud','off'].includes(cfg.sync_mode)||(expectedMode!=='any'&&cfg.sync_mode!==expectedMode)||typeof cfg.sync_local_pdfs!=='boolean'||typeof cfg.store_online_pdfs!=='boolean'||!['source','cloud'].includes(cfg.online_pdf_preference)||!(Number.isSafeInteger(cfg.updated_at)||(cfg.sync_mode==='off'&&cfg.updated_at===null)))throw Error('Unexpected acceptance settings');
      const {sync_mode,sync_local_pdfs,store_online_pdfs,online_pdf_preference,updated_at}=cfg;
      return {sync_mode,sync_local_pdfs,store_online_pdfs,online_pdf_preference,updated_at};
    }
    async function readSettings(){
      return validated(await (await request('/api/orna/v1/settings',{bearer:true})).json());
    }
    async function configureScenario(scenario){
      if(expectedMode!=='any')throw Error('Only the settings coordinator may configure scenarios');
      const desired=scenarioSettings(scenario);
      // Never weaken the production entitlement gate to make an acceptance
      // run pass. The coordinator checks the authenticated account's actual
      // effective entitlement before attempting any settings mutation.
      const billing=await (await request('/api/orna/v1/billing/entitlements',{bearer:true})).json();
      const plan=billing?.effective_plan,caps=billing?.entitlements?.capabilities;
      if(billing?.schema_version!==1||!['free','plus','pro'].includes(plan)||
         !caps||['cloud_sync','online_pdf_storage','local_pdf_storage'].some(key=>typeof caps[key]!=='boolean'))throw Error('Invalid production entitlement');
      const label={free:'Free',plus:'Plus',pro:'Pro'}[plan];
      if(desired.sync_local_pdfs&&(!caps.cloud_sync||!caps.local_pdf_storage||plan!=='pro'))throw Error('Production acceptance scenario '+scenario+' requires Pro; dedicated account is '+label);
      if((desired.sync_mode==='orna_cloud'||desired.store_online_pdfs)&&(!caps.cloud_sync||plan==='free'||(desired.store_online_pdfs&&!caps.online_pdf_storage)))throw Error('Production acceptance scenario '+scenario+' requires Plus or Pro; dedicated account is '+label);
      for(let attempt=0;attempt<6;attempt++){
        const current=await readSettings();
        if(matches(current,desired))return current;
        // The API only supports Off writes as confirmed Cloud -> Off transitions.
        const target=desired.sync_mode==='off'&&current.sync_mode==='off'?{...desired,sync_mode:'orna_cloud'}:desired;
        const patch={...target,expected_updated_at:current.updated_at,...(target.sync_mode==='off'?{confirm_disable:true}:{})};
        try{
          const saved=validated(await (await request('/api/orna/v1/settings',{bearer:true,body:patch})).json());
          if(!matches(saved,target))throw Error('Acceptance settings update not confirmed');
          const confirmed=await readSettings();
          if(!matches(confirmed,target)||confirmed.updated_at!==saved.updated_at)throw Error('Acceptance settings changed after update');
          if(matches(confirmed,desired))return confirmed;
        }catch(error){if(error.status!==409)throw error;}
      }
      throw Error('Acceptance settings update conflicted');
    }
    const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
    async function archiveEvidence(key,m){
      if(!/^[A-Za-z0-9_-]{43}$/.test(key))throw Error('Invalid archive key');
      const path='/api/orna/v1/pdf/'+key;
      if((await (await request(path,{bearer:true})).json()).status!=='stored')throw Error('Archive not stored');
      const {url}=await (await request(path+'/open-direct',{body:{},bearer:true})).json();
      let identity,sha256,bytes,etag,lastModified;
      try{
        const u=new URL(url);
        if(u.protocol!=='https:'||u.port||u.username||u.password||u.hash||!/^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/.test(u.hostname)||!u.pathname.startsWith('/orna-storage/'+encodeURIComponent(user.id)+'/'+key+'/')||!/^[a-f0-9]{64}$/.test(u.searchParams.get('X-Amz-Signature')||''))throw Error();
        const r=await fetcher(u.href,{credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(30000)});
        if(!r.ok)throw Error();
        const data=Buffer.from(await r.arrayBuffer());if(data.subarray(0,5).toString()!=='%PDF-')throw Error();
        identity=digest(u.origin+u.pathname);sha256=digest(data);bytes=data.length;etag=r.headers.get('etag');lastModified=r.headers.get('last-modified');
      }catch{throw Error('Archive identity or integrity unavailable');}
      const metadataPath='/api/orna/v1/pdf-metadata/'+key;
      if(m?.page_count!==12||!/^[a-f0-9-]{36}$/.test(m.cover_id||''))throw Error('Cloud PDF metadata not ready');
      const cover=await request(metadataPath+'/cover',{bearer:true});
      if(!/^image\/jpeg(?:;|$)/i.test(cover.headers.get('content-type')||''))throw Error('Cloud PDF cover not ready');
      const data=Buffer.from(await cover.arrayBuffer());
      if(data.length<4)throw Error('Empty cloud cover');
      return {identity,sha256,bytes,etag,lastModified,coverId:m.cover_id,coverHash:digest(data),pageCount:m.page_count};
    }
    const credential={token,expiresAt:result.expires_at,refreshToken,deviceId:result.device_id,scope:'device:'+result.device_id,user};
    return {token,expiresAt:result.expires_at,credential,userId:user.id,close,settings:readSettings,archiveEvidence,
      pdfPolicy:{online:settings.store_online_pdfs===true,preference:settings.online_pdf_preference==='cloud'?'cloud':'source'},
      configureScenario,
      async pull(key){const {records}=await (await request('/api/orna/v1/progress/pull',{body:{keys:[key]},bearer:true})).json();return records?.find(r=>r.key===key)||null;}};
  }catch(e){await close();throw e;}
}
