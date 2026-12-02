import {createHash} from 'node:crypto';
// Production acceptance uses ordinary verified-account login and the same
// PKCE exchange as Orna. Never grant D1 admin access to a runner or log secrets.
import {createAuthorization,parseCallback} from '../src/account-client.mjs';

const origin='https://swordlab.dev';
export async function openProductionSession({email,password,clientId,fetcher=fetch,expectedMode='orna_cloud'}){
  if(!['orna_cloud','off'].includes(expectedMode))throw Error('Invalid acceptance mode');
  if(!email||!password)throw Error('Configure the dedicated acceptance account secrets');
  let cookie='',token;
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
    if(token)await request('/api/orna/v1/account/logout',{body:{},bearer:true}).catch(()=>{});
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
    const result=await (await request('/api/orna/v1/account/token',{body:{client_id:clientId,redirect_uri:auth.redirect,code,code_verifier:auth.verifier}})).json();
    if(!/^[A-Za-z0-9_-]{43}$/.test(result.access_token||'')||!Number.isFinite(result.expires_at)||result.expires_at<=Date.now())throw Error('Invalid production extension credential');
    token=result.access_token;
    const {user}=await (await request('/api/orna/v1/account/me',{bearer:true})).json();
    const settings=await (await request('/api/orna/v1/settings',{bearer:true})).json();
    if(!user?.id||settings.user_id!==user.id||settings.sync_mode!==expectedMode)throw Error('Acceptance account must be verified and already use '+expectedMode);
    async function ensurePdfStorage(local){
      if(expectedMode==='off')throw Error('Off acceptance must never change settings');
      const desired=local?{local:true}:{online:true,preference:'cloud'};
      for(let attempt=0;attempt<3;attempt++){
        const current=await (await request('/api/orna/v1/settings',{bearer:true})).json();
        if(current.user_id!==user.id||current.sync_mode!=='orna_cloud'||typeof current.sync_local_pdfs!=='boolean'||typeof current.store_online_pdfs!=='boolean'||!['source','cloud'].includes(current.online_pdf_preference)||!Number.isSafeInteger(current.updated_at))throw Error('Invalid acceptance account settings');
        const patch={sync_mode:'orna_cloud',sync_local_pdfs:local||current.sync_local_pdfs,
          store_online_pdfs:!local||current.store_online_pdfs,
          online_pdf_preference:local?current.online_pdf_preference:'cloud',expected_updated_at:current.updated_at};
        if(current.sync_local_pdfs===patch.sync_local_pdfs&&current.store_online_pdfs===patch.store_online_pdfs&&current.online_pdf_preference===patch.online_pdf_preference)return desired;
        try{
          const saved=await (await request('/api/orna/v1/settings',{bearer:true,body:patch})).json();
          if(saved.user_id!==user.id||saved.sync_mode!==patch.sync_mode||saved.sync_local_pdfs!==patch.sync_local_pdfs||saved.store_online_pdfs!==patch.store_online_pdfs||saved.online_pdf_preference!==patch.online_pdf_preference)throw Error('Acceptance settings update not confirmed');
          return desired;
        }catch(error){if(error.status!==409||attempt===2)throw error;}
      }
      throw Error('Acceptance settings update conflicted');
    }
    async function readSettings(){
      const cfg=await (await request('/api/orna/v1/settings',{bearer:true})).json();
      if(cfg.user_id!==user.id||cfg.sync_mode!==expectedMode||typeof cfg.sync_local_pdfs!=='boolean'||typeof cfg.store_online_pdfs!=='boolean'||!['source','cloud'].includes(cfg.online_pdf_preference)||!Number.isSafeInteger(cfg.updated_at))throw Error('Unexpected acceptance settings');
      const {sync_mode,sync_local_pdfs,store_online_pdfs,online_pdf_preference,updated_at}=cfg;
      return {sync_mode,sync_local_pdfs,store_online_pdfs,online_pdf_preference,updated_at};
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
    return {token,expiresAt:result.expires_at,userId:user.id,close,settings:readSettings,archiveEvidence,
      pdfPolicy:{online:settings.store_online_pdfs===true,preference:settings.online_pdf_preference==='cloud'?'cloud':'source'},
      ensureOnlinePdfStorage:()=>ensurePdfStorage(false),
      ensureLocalPdfStorage:()=>ensurePdfStorage(true),
      async pull(key){const {records}=await (await request('/api/orna/v1/progress/pull',{body:{keys:[key]},bearer:true})).json();return records?.find(r=>r.key===key)||null;}};
  }catch(e){await close();throw e;}
}
