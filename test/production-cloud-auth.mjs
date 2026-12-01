// Production acceptance uses ordinary verified-account login and the same
// PKCE exchange as Orna. Never grant D1 admin access to a runner or log secrets.
import {createAuthorization,parseCallback} from '../src/account-client.mjs';

const origin='https://swordlab.dev';
export async function openProductionSession({email,password,clientId,fetcher=fetch}){
  if(!email||!password)throw Error('Configure the dedicated acceptance account secrets');
  let cookie='',token;
  async function request(path,{body,web=false,bearer=false}={}){
    const headers={Origin:origin};
    if(web&&cookie)headers.Cookie=cookie;
    if(bearer&&token)headers.Authorization='Bearer '+token;
    if(body!==undefined)headers['Content-Type']='application/json';
    const res=await fetcher(origin+path,{method:body===undefined?'GET':'POST',headers,
      body:body===undefined?undefined:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(15000)});
    if(!res.ok)throw Error('Production '+path+' returned HTTP '+res.status);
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
    if(!user?.id||settings.user_id!==user.id||settings.sync_mode!=='orna_cloud')throw Error('Acceptance account must be verified and have Orna Cloud enabled');
    return {token,expiresAt:result.expires_at,userId:user.id,close,
      pdfPolicy:{online:settings.store_online_pdfs===true,preference:settings.online_pdf_preference==='cloud'?'cloud':'source'},
      async pull(key){const {records}=await (await request('/api/orna/v1/progress/pull',{body:{keys:[key]},bearer:true})).json();return records?.find(r=>r.key===key)||null;}};
  }catch(e){await close();throw e;}
}
