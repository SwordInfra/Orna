// Run the shipped account client against the actual Website Worker and D1.
// No production service, secrets, account, or clock changes are required.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile,readdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createAccountClient,ACCOUNT_KEY,ACCOUNT_AUTH_KEY,ACCOUNT_EPOCH_KEY} from '../src/account-client.mjs';

const website=resolve(process.env.ORNA_WEBSITE_DIR||'website-fixture');
const requireWebsite=createRequire(join(website,'package.json'));
const {Miniflare,convertV4MiniflareOptions}=requireWebsite('miniflare');
const {default:worker}=await import(pathToFileURL(join(website,'src/index.mjs')));
const {createAuth}=await import(pathToFileURL(join(website,'src/shared/auth/auth.mjs')));
const {issueInvitation}=await import(pathToFileURL(join(website,'src/shared/auth/invitations.mjs')));
const origin='https://swordlab.dev',id='a'.repeat(32);
const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'cross-repo-device-leases'},compatibilityDate:'2026-10-26'}));
const db=await mf.getD1Database('AUTH_DB');
const emails=[];
const env={AUTH_DB:db,ORNA_CRX_EXTENSION_ID:id,BETTER_AUTH_SECRET:'fixture-only-'+crypto.randomUUID()+crypto.randomUUID(),ORNA_COMMERCIALIZATION_ENABLED:'false',ORNA_CLOUD_ENTITLEMENTS_ENABLED:'true',EMAIL:{send:async mail=>{emails.push(mail);}}};
const tasks=[],ctx={waitUntil:p=>tasks.push(p)};
const agent='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/158.0.0.0 Edg/158.0.0.0';
const request=(path,body,headers={})=>worker.fetch(new Request(origin+path,{method:body===undefined?'GET':'POST',headers:{origin,'cf-connecting-ip':'203.0.113.24','user-agent':agent,...(body===undefined?{}:{'content-type':'application/json'}),...headers},body:body===undefined?undefined:JSON.stringify(body)}),env,ctx);
const ok=async r=>{assert.equal(r.status,200,await r.clone().text());return r.json();};
const storage=values=>({get:async k=>({[k]:values[k]}),set:async p=>Object.assign(values,structuredClone(p)),remove:async k=>{delete values[k];}});
function device(cookie,ip='203.0.113.24'){
  const local={books:[{id:'local-record'}]},session={},tabs=new Map(),source={id:1,windowId:1};
  const browser={runtime:{id},identity:{getRedirectURL:()=>`https://${id}.chromiumapp.org/swordlab`},storage:{local:storage(local),session:storage(session)},tabs:{
    create:async props=>{const t={id:2,...props};tabs.set(2,t);return {...t};},
    get:async k=>({...tabs.get(k)}),update:async(k,p)=>{Object.assign(tabs.get(k),p);return {...tabs.get(k)};}
  }};
  const fetcher=(url,opts)=>{assert.equal(new URL(url).origin,origin);const headers=new Headers(opts.headers);headers.set('cf-connecting-ip',ip);headers.set('user-agent',agent);return worker.fetch(new Request(url,{...opts,headers}),env,ctx);};
  const client=createAccountClient(browser,fetcher);
  return {local,client,setIp:v=>ip=v,credential:()=>local[ACCOUNT_KEY],async login(){
    assert.equal((await client.signIn(source)).state,'authorizing');
    const {auth,tabId}=session[ACCOUNT_AUTH_KEY];
    const u=new URL(auth.url),body=Object.fromEntries(['client_id','redirect_uri','state','code_challenge','code_challenge_method'].map(k=>[k,u.searchParams.get(k)]));
    const {redirect}=await ok(await request('/api/account/authorize',body,{cookie}));
    u.hash='orna-callback='+encodeURIComponent(redirect);tabs.get(tabId).url=u.href;
    return client.completeSignIn(tabId,u.href);
  }};
}
const oldFetch=globalThis.fetch;
try{
  const credentials={email:'reader@example.test',password:'fixture-password-1234'};
  for(const file of (await readdir(join(website,'migrations/auth'))).filter(f=>f.endsWith('.sql')).sort()){
    // The legacy Free account must predate the automatic-trial migration.
    if(file==='0031_orna_automatic_trial.sql'){
      await createAuth(env,origin,ctx).api.signUpEmail({body:{...credentials,name:'Fixture Reader'}});
      await db.prepare('UPDATE user SET emailVerified=1 WHERE email=?').bind(credentials.email).run();
    }
    const sql=(await readFile(join(website,'migrations/auth',file),'utf8')).replace(/^--.*$/gm,'');
    for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
  }
  const login=await request('/api/auth/sign-in/email',credentials);
  assert.equal(login.status,200,await login.clone().text());
  const cookie=login.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');
  const list=()=>request('/api/products/orna/devices',undefined,{cookie}).then(ok);
  const remove=device_id=>request('/api/products/orna/devices',{device_id},{cookie}).then(ok);
  const a=device(cookie),b=device(cookie),c=device(cookie),d=device(cookie);
  assert.equal((await a.login()).result.state,'signed-in');
  assert.equal((await b.login()).error,'device_limit_reached');
  assert.equal(b.credential(),undefined);
  assert.equal((await list()).online,1);
  assert.equal((await list()).limit,1);
  assert.equal((await list()).devices[0].ip,'203.0.113.24');
  const user=a.credential().user.id;
  const settings=await a.client.authorizedFetch(origin+'/api/orna/v1/settings',{method:'GET'},a.credential());
  assert.equal((await ok(settings)).sync_mode,'off');
  a.setIp('2001:db8::1');await a.client.heartbeat();
  assert.equal((await list()).devices[0].ip,'2001:db8::1');
  assert.equal((await list()).online,1);
  const aId=a.credential().deviceId,epoch=a.local[ACCOUNT_EPOCH_KEY];
  // Simulate server-observed absence using only the isolated D1 fixture.
  await db.prepare('UPDATE orna_device_session SET lease_expires_at=? WHERE id=?').bind(Date.now()-1,aId).run();
  assert.equal((await list()).online,0);
  assert.equal((await b.login()).result.state,'signed-in');
  await a.client.heartbeat();
  assert.equal((await a.client.localStatus()).error,'device_limit_reached');
  assert.equal(a.local[ACCOUNT_EPOCH_KEY],epoch);
  assert.deepEqual(a.local.books,[{id:'local-record'}]);
  assert.equal((await request('/api/products/orna/devices',{device_id:b.credential().deviceId},{cookie,origin:'https://untrusted.invalid'})).status,403);
  await remove(b.credential().deviceId);
  await b.client.heartbeat();
  assert.equal((await b.client.localStatus()).state,'signed-out');
  assert.deepEqual(b.local.books,[{id:'local-record'}]);
  await a.client.heartbeat();
  assert.equal((await a.client.localStatus()).error,undefined);
  assert.equal(a.credential().deviceId,aId);
  assert.equal((await list()).online,1);
  const now=Date.now();
  await db.prepare("INSERT INTO orna_subscriptions(user_id,plan,status,period_start_at,period_end_at,cancel_at_period_end,updated_at) VALUES (?,'plus','active',?,?,0,?)").bind(user,now-1000,now+3600000,now).run();
  const candidates=await Promise.all([b,c,d].map(x=>x.login()));
  assert.equal(candidates.filter(x=>x.result?.state==='signed-in').length,2);
  assert.equal(candidates.filter(x=>x.error==='device_limit_reached').length,1);
  assert.equal((await list()).online,3);
  assert.equal((await list()).limit,3);
  await a.client.signOut();assert.equal((await list()).online,2);
  const denied=[b,c,d].find(x=>!x.credential());assert.equal((await denied.login()).result.state,'signed-in');
  assert.equal((await list()).online,3);
  // Upgrade uses the new effective plan immediately. A downgrade never
  // silently revokes already online devices, but blocks new admission.
  await db.prepare("UPDATE orna_subscriptions SET plan='pro' WHERE user_id=?").bind(user).run();
  const proDevices=Array.from({length:8},()=>device(cookie));
  const proResults=await Promise.all(proDevices.map(x=>x.login()));
  assert.equal(proResults.filter(x=>x.result?.state==='signed-in').length,7);
  assert.equal(proResults.filter(x=>x.error==='device_limit_reached').length,1);
  assert.equal((await list()).online,10);assert.equal((await list()).limit,10);
  await db.prepare("UPDATE orna_subscriptions SET plan='plus' WHERE user_id=?").bind(user).run();
  const over=await list();assert.equal(over.over_limit,true);assert.equal(over.limit,3);
  assert.equal((await device(cookie).login()).error,'device_limit_reached');
  const stillOnline=proDevices.find(x=>x.credential());await stillOnline.client.heartbeat();
  assert.equal((await stillOnline.client.localStatus()).state,'signed-in');
  env.ORNA_COMMERCIALIZATION_ENABLED='false';env.ORNA_CHECKOUT_ENABLED='false';
  assert.equal((await device(cookie).login()).error,'device_limit_reached');
  assert.equal((await request('/api/products/orna/devices',undefined,{cookie})).status,200);
  // Canonical invite-only registration and the actual verification link
  // create a trial in the Worker database. No local activation or paid flow.
  env.ORNA_COMMERCIALIZATION_ENABLED='true';env.ACCOUNT_INVITE_ONLY='true';
  env.TURNSTILE_SECRET_KEY='fixture';env.TURNSTILE_SITE_KEY='fixture';
  globalThis.fetch=async(input,init)=>String(input).includes('challenges.cloudflare.com/turnstile/v0/siteverify')?Response.json({success:true,hostname:'swordlab.dev'}):oldFetch(input,init);
  const invited={email:'invited@example.test',password:'fixture-password-1234'};
  const signup=inviteCode=>request('/api/auth/sign-up/email',{...invited,name:'Invited Reader',turnstileToken:'fixture',...(inviteCode?{inviteCode}:{})});
  assert.equal((await signup()).status,403);
  const invitation=await issueInvitation(db,'fixture',7);
  const registered=await signup(invitation.code);
  assert.equal(registered.status,200,await registered.clone().text());
  const newUser=await db.prepare('SELECT id FROM user WHERE email=?').bind(invited.email).first();
  assert.ok(newUser?.id);
  const trialRow=()=>db.prepare('SELECT * FROM orna_trials WHERE user_id=?').bind(newUser.id).first();
  assert.equal(await trialRow(),null);
  const verification=emails.filter(mail=>mail.to===invited.email).at(-1)?.text.match(/https:\/\/swordlab\.dev\/api\/auth\/verify-email\?[^\s]+/)?.[0];
  assert.ok(verification,'verification email contains the real Worker URL');
  const verify=await worker.fetch(new Request(verification),env,ctx);
  assert.ok([200,302,303].includes(verify.status),await verify.clone().text());
  const initial=await trialRow();assert.ok(initial,'verified registration receives automatic trial');
  assert.equal(initial.ends_at-initial.started_at,7*86400000);
  const newLogin=await request('/api/auth/sign-in/email',invited);
  assert.equal(newLogin.status,200,await newLogin.clone().text());
  const newCookie=newLogin.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');
  const newDevice=device(newCookie);
  assert.equal((await newDevice.login()).result.state,'signed-in');
  assert.deepEqual(await newDevice.client.billingConfig(),{enabled:true});
  const billing=await newDevice.client.billingStatus(newUser.id);
  assert.equal(billing.effective_plan,'pro');assert.equal(billing.source,'trial');
  assert.equal(billing.eligible,false);assert.equal(billing.trial.ends_at,initial.ends_at);
  const web=await ok(await request('/api/products/orna/billing/v1/trial',undefined,{cookie:newCookie}));
  assert.equal(web.effective_plan,billing.effective_plan);assert.equal(web.trial.ends_at,billing.trial.ends_at);
  assert.equal((await ok(await request('/api/products/orna/devices',undefined,{cookie:newCookie}))).limit,10);
  // Legacy activation remains read-only for compatibility and cannot extend
  // this trial or grant one to a pre-migration account.
  const legacy=await ok(await request('/api/products/orna/billing/v1/trial',{confirm:true},{cookie:newCookie}));
  assert.equal(legacy.trial.ends_at,initial.ends_at);assert.deepEqual(await trialRow(),initial);
  assert.equal((await request('/api/products/orna/billing/v1/trial',{confirm:true},{cookie})).status,409);
  assert.equal(await db.prepare('SELECT * FROM orna_trials WHERE user_id=?').bind(user).first(),null);
  // Move the disposable trial to its exact expiry; both clients observe Free
  // and the account's device limit changes without deleting reading data.
  const expiredAt=Date.now()-1;
  await db.prepare('UPDATE orna_trials SET started_at=?,ends_at=? WHERE user_id=?').bind(expiredAt-7*86400000,expiredAt,newUser.id).run();
  const ended=await newDevice.client.billingStatus(newUser.id);
  assert.equal(ended.effective_plan,'free');assert.equal(ended.trial.status,'expired');
  assert.equal((await ok(await request('/api/products/orna/devices',undefined,{cookie:newCookie}))).limit,1);
  assert.deepEqual(newDevice.local.books,[{id:'local-record'}]);
  console.log('PASS real Worker invited registration, email verification, automatic Pro trial, read-only legacy activation, web/extension agreement, expiry and device limits');
  console.log('PASS actual Orna client + Website Worker + D1: Free/Plus/Pro admission and downgrade, Cloud Sync Off, IPv6, expiry/reconnect, Console removal, revocation, logout, independent of commercial and checkout gates');
}finally{globalThis.fetch=oldFetch;await Promise.allSettled(tasks);await mf.dispose();}
