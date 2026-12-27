import test from 'node:test';
import assert from 'node:assert/strict';
import {createAuthorization,parseCallback,createAccountClient,ACCOUNT_AUTH_KEY,ACCOUNT_KEY,ACCOUNT_EPOCH_KEY} from '../src/account-client.mjs';

const id='a'.repeat(32), redirect='https://'+id+'.chromiumapp.org/swordlab';
const source={id:3,windowId:7,url:'chrome-extension://'+id+'/src/account.html'};
const token='t'.repeat(43), user={id:'u',name:'Reader',email:'r@example.test'};
const storageAPI=values=>({get:async key=>({[key]:values[key]}),set:async patch=>Object.assign(values,structuredClone(patch)),remove:async key=>{delete values[key];}});
function fixture(){
 const local={books:[{id:'original'}]},session={},tabs=new Map([[source.id,{...source}]]),calls=[];
 let nextId=10;
 const browser={runtime:{id},identity:{getRedirectURL:()=>redirect,launchWebAuthFlow:()=>assert.fail('must not open an auth popup')},
  storage:{local:storageAPI(local),session:storageAPI(session)},tabs:{
   create:async options=>{calls.push(['create',options]);const tab={id:nextId++,...options};tabs.set(tab.id,tab);return {...tab};},
   get:async tabId=>{if(!tabs.has(tabId))throw Error('closed');return {...tabs.get(tabId)};},
   update:async(tabId,props)=>{calls.push(['update',tabId,props]);if(!tabs.has(tabId))throw Error('closed');Object.assign(tabs.get(tabId),props);return {...tabs.get(tabId)};}
  },windows:{update:async(...args)=>calls.push(['window',...args])}};
 const pending=()=>session[ACCOUNT_AUTH_KEY];
 const callback=(auth=pending()?.auth)=>{const url=new URL(auth.url);url.hash='orna-callback='+encodeURIComponent(redirect+'?state='+auth.state+'&code='+'c'.repeat(43));return url.href;};
 return {local,session,tabs,calls,browser,pending,callback};
}
const successful=async(url,options)=>{
 if(url.endsWith('/token'))return Response.json({access_token:token,expires_at:Date.now()+50000,token_type:'Bearer'});
 if(url.endsWith('/me'))return Response.json({user});
 if(url.endsWith('/logout'))return Response.json({ok:true});
 throw Error('Unexpected request');
};

test('authorization binds state, client and PKCE challenge; rejects forged callbacks',async()=>{
 const auth=await createAuthorization(id,redirect);
 const url=new URL(auth.url);
 assert.equal(url.origin,'https://swordlab.dev');
 assert.equal(url.searchParams.get('client_id'),id);
 assert.equal(url.searchParams.get('redirect_uri'),redirect);
 assert.equal(url.searchParams.get('code_challenge_method'),'S256');
 assert.equal(url.searchParams.get('state'),auth.state);
 assert.notEqual(url.searchParams.get('code_challenge'),auth.verifier);
 const code='c'.repeat(43);
 assert.equal(parseCallback(redirect+'?state='+auth.state+'&code='+code,auth),code);
 for(const invalid of [redirect+'?state=wrong&code='+code,redirect+'?state='+auth.state+'&code=x','https://evil.test/swordlab?state='+auth.state+'&code='+code,redirect+'?state='+auth.state+'&code='+code+'&code='+code])assert.throws(()=>parseCallback(invalid,auth));
});

test('opens a normal tab in the initiating browser window and reuses it on repeated login',async()=>{
 const x=fixture(),client=createAccountClient(x.browser,successful);
 assert.equal((await client.signIn(source)).state,'authorizing');
 const pending=x.pending();
 assert.equal(pending.sourceTabId,source.id);
 assert.equal(pending.windowId,source.windowId);
 assert.deepEqual(x.calls[0],['create',{windowId:source.windowId,url:'about:blank',active:true}]);
 assert.equal(new URL(x.tabs.get(pending.tabId).url).searchParams.get('transport'),'tab');
 assert.equal((await client.signIn(source)).state,'authorizing');
 assert.equal(x.calls.filter(c=>c[0]==='create').length,1);
 assert.equal((await client.status()).state,'authorizing');
});

test('callback survives background restart, saves only extension credential and sign out preserves records',async()=>{
 const x=fixture(),requests=[];
 const fetcher=async(url,options)=>{requests.push([url,options]);return successful(url,options);};
 await createAccountClient(x.browser,fetcher).signIn(source);
 const {tabId}=x.pending(),url=x.callback();
 x.tabs.get(tabId).url=url;
 const resumed=createAccountClient(x.browser,fetcher);
 const result=await resumed.completeSignIn(tabId,url);
 assert.equal(result.result.user.name,'Reader');
 assert.equal(result.flow.sourceTabId,source.id);
 assert.equal(x.pending(),undefined);
 assert.equal(requests[0][1].credentials,'omit');
 assert.equal(requests[1][1].headers.Authorization,'Bearer '+token);
 assert.deepEqual(Object.keys(x.local).sort(),[ACCOUNT_KEY,ACCOUNT_EPOCH_KEY,'books'].sort());
 const signedInEpoch=x.local[ACCOUNT_EPOCH_KEY];
 assert.equal((await resumed.signOut()).state,'signed-out');
 assert.notEqual(x.local[ACCOUNT_EPOCH_KEY],signedInEpoch);
 assert.deepEqual(requests.map(([url])=>url),['token','me','logout'].map(endpoint=>'https://swordlab.dev/api/orna/v1/account/'+endpoint));
 assert.deepEqual(x.local.books,[{id:'original'}]);
 assert.equal(x.local[ACCOUNT_KEY],undefined);
 assert.match(x.local[ACCOUNT_EPOCH_KEY],/^[A-Za-z0-9_-]{43}$/);
});

test('rejects foreign tabs, origins, changed query state and forged callbacks before exchange',async()=>{
 const x=fixture(),client=createAccountClient(x.browser,()=>assert.fail('must not exchange forged code'));
 await client.signIn(source);
 const {tabId}=x.pending(),url=x.callback();
 assert.equal(await client.completeSignIn(tabId+1,url),null);
 for(const bad of [url.replace('swordlab.dev','evil.test'),url.replace('/account/','/other/'),url.replace('transport=tab','transport=popup'),url.replace('code_challenge_method=S256','code_challenge_method=plain'),url.replace(/state%3D[A-Za-z0-9_-]+/,'state%3Dwrong')])assert.equal(await client.completeSignIn(tabId,bad),null);
 assert.ok(x.pending());
 await client.cancelSignIn(tabId);
 assert.equal(x.pending(),undefined);
 assert.equal((await client.status()).state,'signed-out');
});

test('logout during token exchange prevents a late credential from being retained',async()=>{
 const x=fixture();let release,entered,revoked=false;
 const enteredPromise=new Promise(resolve=>{entered=resolve;});
 const client=createAccountClient(x.browser,async(url,options)=>{
  if(url.endsWith('/token')){entered();await new Promise(resolve=>{release=resolve;});}
  if(url.endsWith('/logout'))revoked=true;
  return successful(url,options);
 });
 await client.signIn(source);const {tabId}=x.pending(),url=x.callback();x.tabs.get(tabId).url=url;
 const completion=client.completeSignIn(tabId,url);await enteredPromise;
 await client.signOut();release();
 assert.equal(await completion,null);
 assert.equal((await client.localStatus()).state,'signed-out');assert.equal(revoked,true);
 assert.deepEqual(x.local.books,[{id:'original'}]);
 assert.equal(x.local[ACCOUNT_KEY],undefined);
 assert.match(x.local[ACCOUNT_EPOCH_KEY],/^[A-Za-z0-9_-]{43}$/);
});

test('duplicate callback events exchange the one-time code only once',async()=>{
 const x=fixture();let requests=0;
 const client=createAccountClient(x.browser,async(url,options)=>{if(url.endsWith('/token'))requests++;return successful(url,options);});
 await client.signIn(source);const {tabId}=x.pending(),url=x.callback();x.tabs.get(tabId).url=url;
 const results=await Promise.all([client.completeSignIn(tabId,url),client.completeSignIn(tabId,url)]);
 assert.equal(requests,1);assert.equal(results.filter(Boolean).length,1);
});

test('login exposes safe failure categories for redirects, invalid grants and network errors',async()=>{
 for(const [fetcher,code] of [
  [async()=>new Response(null,{status:302,headers:{location:'https://example.test/private'}}),'access_redirect'],
  [async()=>({type:'opaqueredirect',status:0,ok:false}),'access_redirect'],
  [async()=>Response.json({error:'invalid_grant'},{status:400}),'invalid_grant'],
  [async()=>Response.json({error:'unavailable'},{status:503}),'service_unavailable'],
  [async()=>{throw new TypeError('sensitive network details');},'network_error'],
  [async()=>new Response('<html>login</html>',{status:200}),'invalid_response']
 ]){
  const x=fixture(),client=createAccountClient(x.browser,async(url,options)=>{assert.equal(options.redirect,'manual');return fetcher();});
  await client.signIn(source);const {tabId}=x.pending(),url=x.callback();x.tabs.get(tabId).url=url;
  const result=await client.completeSignIn(tabId,url);
  assert.equal(result.error,code);assert.equal(x.pending(),undefined);
 }
});

test('persistent session survives offline expiry and restart; one durable renewal proposal is replayed',async()=>{
 const x=fixture(),old={token,expiresAt:Date.now()-1,refreshToken:'r'.repeat(43),deviceId:'device',scope:'device:device',user};
 x.local[ACCOUNT_KEY]=old;
 let online=false,proposal,attempts=0;
 const fetcher=async(url,opts)=>{
   if(!online)throw Error('offline');
   if(url.endsWith('/refresh')){
     attempts++;const body=JSON.parse(opts.body);
     if(!proposal){proposal=body;throw Error('lost response');}
     assert.deepEqual(body,proposal);
     return Response.json({access_token:body.next_access_token,refresh_token:body.next_refresh_token,device_id:old.deviceId,expires_at:Date.now()+3600000,token_type:'Bearer',user});
   }
   if(url.endsWith('/me'))return Response.json({user});
   throw Error('unexpected');
 };
 let client=createAccountClient(x.browser,fetcher);
 assert.equal((await client.localStatus()).state,'signed-in');
 assert.equal((await client.status()).state,'signed-in');
 assert.equal(x.local[ACCOUNT_KEY].user.id,user.id);
 online=true;
 assert.equal((await client.status()).offline,true);
 client=createAccountClient(x.browser,fetcher);
 const results=await Promise.all([client.ensureAccess(),client.ensureAccess()]);
 assert.equal(attempts,2);
 assert.equal(results[0].token,proposal.next_access_token);
 assert.deepEqual(results[0],results[1]);
 assert.equal(x.local[ACCOUNT_KEY].scope,old.scope);
 assert.equal(x.local[ACCOUNT_KEY].renewal,undefined);
});

test('offline explicit logout clears identity and queues revocation without restoring login',async()=>{
 const x=fixture();x.local[ACCOUNT_KEY]={token,expiresAt:Date.now()-1,refreshToken:'r'.repeat(43),deviceId:'device',scope:'device:device',user};
 let online=false,revoked=[];
 const client=createAccountClient(x.browser,async(url,opts)=>{
   if(!online)throw Error('offline');
   assert.ok(url.endsWith('/logout'));revoked.push(JSON.parse(opts.body).refresh_token);return Response.json({ok:true});
 });
 assert.equal((await client.signOut()).state,'signed-out');
 assert.equal((await client.localStatus()).state,'signed-out');
 online=true;
 await createAccountClient(x.browser,async(url,opts)=>{assert.ok(url.endsWith('/logout'));revoked.push(JSON.parse(opts.body).refresh_token);return Response.json({ok:true});}).maintain();
 assert.deepEqual(revoked,['r'.repeat(43)]);
 assert.equal(x.local[ACCOUNT_KEY],undefined);
});

test('cloud requests renew once on 401, replay the original mutation, and keep stable scope',async()=>{
 const x=fixture(),saved={token,expiresAt:Date.now()+3600000,refreshToken:'r'.repeat(43),deviceId:'device',scope:'device:device',user};
 x.local[ACCOUNT_KEY]=saved;
 x.local[ACCOUNT_EPOCH_KEY]='stable-epoch';
 const mutations=[];let renewals=0;
 const client=createAccountClient(x.browser,async(url,opts)=>{
   if(url.endsWith('/refresh')){
     renewals++;const body=JSON.parse(opts.body);
     return Response.json({access_token:body.next_access_token,refresh_token:body.next_refresh_token,device_id:saved.deviceId,expires_at:Date.now()+3600000,token_type:'Bearer',user});
   }
   mutations.push({auth:opts.headers.Authorization,body:opts.body});
   return opts.headers.Authorization==='Bearer '+token?Response.json({error:'sign_in_required'},{status:401}):Response.json({ok:true});
 });
 const url='https://swordlab.dev/api/orna/v1/progress/push',body=JSON.stringify({changes:[{mutation_id:'stable'}]});
 const options={method:'POST',headers:{Authorization:'Bearer '+token},body};
 assert.deepEqual(await (await client.authorizedFetch(url,options,saved)).json(),{ok:true});
 assert.equal(renewals,1);
 assert.deepEqual(mutations.map(m=>m.body),[body,body]);
 assert.equal(x.local[ACCOUNT_KEY].scope,saved.scope);
 assert.equal(x.local[ACCOUNT_EPOCH_KEY],'stable-epoch');
 assert.notEqual(mutations[0].auth,mutations[1].auth);
 await assert.rejects(client.authorizedFetch('https://elsewhere.test/',options,saved));
 x.local[ACCOUNT_KEY]={...saved,scope:'device:other',user:{...user,id:'other'}};
 await assert.rejects(client.authorizedFetch(url,options,saved));
 assert.equal(mutations.length,2);
});

test('valid legacy session upgrades without changing its cached cloud scope',async()=>{
 const x=fixture(),old={token,expiresAt:Date.now()+3600000};
 x.local[ACCOUNT_KEY]=old;
 const {credentialScope}=await import('../src/account-client.mjs');
 const scope=await credentialScope(old);
 const client=createAccountClient(x.browser,async(url,opts)=>{
   assert.ok(url.endsWith('/upgrade'));
   assert.equal(opts.headers.Authorization,'Bearer '+token);
   const body=JSON.parse(opts.body);
   return Response.json({access_token:body.next_access_token,refresh_token:body.next_refresh_token,device_id:'device',expires_at:Date.now()+3600000,token_type:'Bearer',user});
 });
 const upgraded=await client.maintain();
 assert.equal(upgraded.user.id,user.id);
 assert.equal(await credentialScope(upgraded),scope);
 assert.equal((await client.localStatus()).state,'signed-in');
});

test('device limit denies new login without saving credentials or altering local records',async()=>{
 const x=fixture(),client=createAccountClient(x.browser,async()=>Response.json({error:'device_limit_reached'},{status:409}));
 await client.signIn(source);const {tabId}=x.pending(),url=x.callback();x.tabs.get(tabId).url=url;
 const result=await client.completeSignIn(tabId,url);
 assert.equal(result.error,'device_limit_reached');
 assert.equal(x.local[ACCOUNT_KEY],undefined);
 assert.deepEqual(x.local.books,[{id:'original'}]);
});

test('heartbeat reacquires slots, preserves local identity when full, and clears revoked credentials',async()=>{
 const x=fixture(),saved={token,expiresAt:Date.now()+3600000,refreshToken:'r'.repeat(43),deviceId:'device',scope:'device:device',user};
 x.local[ACCOUNT_KEY]=saved;x.local[ACCOUNT_EPOCH_KEY]='epoch';
 let mode='full',requests=[];
 const client=createAccountClient(x.browser,async(url,opts)=>{
   requests.push(url.split('/').at(-1));
   if(url.endsWith('/heartbeat')){
     assert.equal(opts.headers.Authorization,'Bearer '+token);
     if(mode==='old')return Response.json({error:'not_found'},{status:404});
     if(mode==='revoked')return Response.json({error:'sign_in_required'},{status:401});
     if(mode==='full')return Response.json({error:'device_limit_reached'},{status:409});
     return Response.json({enabled:true});
   }
   if(url.endsWith('/refresh'))return Response.json({error:'invalid_grant'},{status:400});
   assert.fail('unexpected request');
 });
 await client.heartbeat();
 assert.equal((await client.localStatus()).error,'device_limit_reached');
 assert.equal(x.local[ACCOUNT_EPOCH_KEY],'epoch');
 assert.equal(x.local[ACCOUNT_KEY].token,token);
 mode='ok';await client.heartbeat();
 assert.equal((await client.localStatus()).error,undefined);
 mode='old';await client.heartbeat();assert.equal((await client.localStatus()).state,'signed-in');
 mode='revoked';await client.heartbeat();
 assert.equal((await client.localStatus()).state,'signed-out');
 assert.notEqual(x.local[ACCOUNT_EPOCH_KEY],'epoch');
 assert.deepEqual(x.local.books,[{id:'original'}]);
 const n=requests.length;await client.heartbeat();assert.equal(requests.length,n);
});

test('billing discovery fails closed; automatic trial is read-only and scoped to the current account',async()=>{
 const x=fixture(),saved={token,expiresAt:Date.now()+3600000,refreshToken:'r'.repeat(43),deviceId:'device',scope:'device:device',user};
 x.local[ACCOUNT_KEY]=saved;
 let enabled=false,activated=false,calls=[];
 const client=createAccountClient(x.browser,async(url,opts)=>{
   const path=new URL(url).pathname;calls.push({path,method:opts.method,body:opts.body});
   if(path.endsWith('/config')){assert.ok(!new Headers(opts.headers).has('authorization'));return enabled?Response.json({enabled:true}):Response.json({error:'not_found'},{status:404});}
   assert.equal(new Headers(opts.headers).get('authorization'),'Bearer '+token);
   if(path.endsWith('/trial')){
     assert.equal(opts.method,'GET');
     return Response.json({schema_version:1,effective_plan:activated?'pro':'free',source:activated?'trial':'free',eligible:false,trial:{status:activated?'active':'not_started',ends_at:activated?Date.now()+604800000:null}});
   }
   assert.fail('unexpected request '+path);
 });
 assert.deepEqual(await client.billingConfig(),{enabled:false});
 assert.deepEqual(await client.billingStatus(),{enabled:false});
 enabled=true;
 assert.equal((await client.billingConfig()).enabled,true);
 await assert.rejects(client.billingStatus('different-account'),e=>e.code==='access_denied');
 assert.equal(client.startTrial,undefined);
 const before=await client.billingStatus(user.id);assert.equal(before.eligible,false);assert.equal(before.effective_plan,'free');
 assert.equal(calls.filter(c=>c.method==='POST').length,0);
 activated=true;const after=await client.billingStatus(user.id);assert.equal(after.effective_plan,'pro');assert.equal(after.source,'trial');
 assert.equal(calls.filter(c=>c.method==='POST').length,0);
 enabled=false;assert.deepEqual(await client.billingStatus(),{enabled:false});
});

test('read-only trial status rejects malformed feature discovery',async()=>{
 const x=fixture();let count=0;
 const client=createAccountClient(x.browser,async()=>{count++;return Response.json({enabled:'true'});});
 assert.deepEqual(await client.billingConfig(),{enabled:false});
 assert.equal(client.startTrial,undefined);
 assert.equal(count,1);
});

const activationDenied=()=>Response.json({error:'orna_activation_required',schema_version:1,activation_url:'https://swordlab.dev/products/orna/activate/'},{status:403});
test('product admission denial at token exchange preserves guest library and reports exact error',async()=>{
 const x=fixture(),client=createAccountClient(x.browser,async()=>activationDenied());
 await client.signIn(source);const {tabId}=x.pending(),url=x.callback();x.tabs.get(tabId).url=url;
 const result=await client.completeSignIn(tabId,url);
 assert.equal(result.error,'orna_activation_required');
 assert.equal(x.local[ACCOUNT_KEY],undefined);
 assert.equal(x.pending(),undefined);
 assert.deepEqual(x.local.books,[{id:'original'}]);
});
for(const first of ['heartbeat','status','refresh','upgrade','cloud']){
 test('activation denial via '+first+' suspends cloud access without losing identity; explicit retry recovers',async()=>{
  const x=fixture(),saved={token,expiresAt:Date.now()+3600000,refreshToken:'r'.repeat(43),deviceId:'device',scope:'device:device',user};
  if(first==='refresh')saved.expiresAt=Date.now()-1000;
  if(first==='upgrade')delete saved.refreshToken;
  x.local[ACCOUNT_KEY]=saved;x.local[ACCOUNT_EPOCH_KEY]='epoch';
  let active=false;const requests=[];
  const client=createAccountClient(x.browser,async(url,opts)=>{
   const op=url.split('/').at(-1);requests.push(op);
   if(!active)return activationDenied();
   if(['upgrade','refresh'].includes(op)){const b=JSON.parse(opts.body);return Response.json({token_type:'Bearer',access_token:b.next_access_token,refresh_token:b.next_refresh_token,expires_at:Date.now()+3600000,user,device_id:'device'});}
   if(op==='me')return Response.json({user});
   if(op==='heartbeat'||op==='settings')return Response.json({ok:true});
   assert.fail(op);
  });
  if(first==='heartbeat')await client.heartbeat();
  else if(first==='status')await client.status();
  else if(first==='cloud')await assert.rejects(client.authorizedFetch('https://swordlab.dev/api/orna/v1/settings',{},saved),e=>e.code==='orna_activation_required');
  else await client.maintain();
  assert.equal(x.local[ACCOUNT_KEY].activationRequired,true);
  assert.equal(x.local[ACCOUNT_EPOCH_KEY],'epoch');
  assert.deepEqual(x.local.books,[{id:'original'}]);
  assert.equal((await client.localStatus()).error,'orna_activation_required');
  const n=requests.length;
  assert.equal((await client.status()).state,'activation-required');
  await client.heartbeat();await client.maintain();
  await assert.rejects(client.authorizedFetch('https://swordlab.dev/api/orna/v1/settings',{},saved),e=>e.code==='orna_activation_required');
  assert.equal(requests.length,n);
  assert.equal((await client.retryStatus()).state,'activation-required');
  active=true;
  assert.equal((await client.retryStatus()).state,'signed-in');
  assert.equal(x.local[ACCOUNT_KEY].activationRequired,undefined);
  assert.equal(x.local[ACCOUNT_EPOCH_KEY],'epoch');
  assert.deepEqual(x.local.books,[{id:'original'}]);
  assert.ok((await client.authorizedFetch('https://swordlab.dev/api/orna/v1/settings',{},x.local[ACCOUNT_KEY])).ok);
 });
}
test('unrelated 403 is not misclassified as a product admission error',async()=>{
 const x=fixture(),client=createAccountClient(x.browser,async()=>Response.json({error:'orna_activation_required',schema_version:2,activation_url:'https://evil.test/'},{status:403}));
 await client.signIn(source);const {tabId}=x.pending(),url=x.callback();x.tabs.get(tabId).url=url;
 assert.equal((await client.completeSignIn(tabId,url)).error,'access_denied');
});

test('admission denial persists across worker restarts and cannot block a different account',async()=>{
 const x=fixture(),saved={token,expiresAt:Date.now()+3600000,refreshToken:'r'.repeat(43),deviceId:'device',scope:'device:device',user};
 x.local[ACCOUNT_KEY]=saved;x.local[ACCOUNT_EPOCH_KEY]='old';
 let finish;const waiting=new Promise(r=>finish=r);
 let sent;const started=new Promise(r=>sent=r);
 const client=createAccountClient(x.browser,async()=>{sent();return waiting;});
 const pending=client.authorizedFetch('https://swordlab.dev/api/orna/v1/settings',{},saved);
 await started;
 x.local[ACCOUNT_KEY]={...saved,token:'n'.repeat(43),scope:'device:other',user:{...user,id:'other'}};
 x.local[ACCOUNT_EPOCH_KEY]='new';finish(activationDenied());
 await assert.rejects(pending);
 assert.equal(x.local[ACCOUNT_KEY].activationRequired,undefined);
 assert.equal(x.local[ACCOUNT_EPOCH_KEY],'new');
 x.local[ACCOUNT_KEY]={...saved,activationRequired:true};
 const restarted=createAccountClient(x.browser,()=>assert.fail('blocked credential must not send network requests'));
 assert.equal((await restarted.status()).state,'activation-required');
 await restarted.heartbeat();await restarted.maintain();
 assert.deepEqual(x.local.books,[{id:'original'}]);
});

test('library header receives the cached name without email, tokens or a foreground network request',async()=>{
 const f=fixture();
 f.local[ACCOUNT_KEY]={token,user,expiresAt:Date.now()+360000};
 const client=createAccountClient(f.browser,async()=>assert.fail('display should use the cache'));
 assert.deepEqual(await client.localStatus(),{state:'signed-in',displayName:'Reader'});
 delete f.local[ACCOUNT_KEY];
 assert.deepEqual(await client.localStatus(),{state:'signed-out'});
});

test('library status never falls back to credentials, email addresses or an unverified plan',async()=>{
 const x=fixture(),client=createAccountClient(x.browser,async()=>assert.fail('cache only'));
 for(const name of ['',user.email,'Reader <'+user.email+'>',token]){
  x.local[ACCOUNT_KEY]={token,expiresAt:Date.now()+360000,user:{...user,name},effective_plan:'pro'};
  assert.deepEqual(await client.localStatus(),{state:'signed-in'});
 }
});

test('the library badge comes only from the current session’s confirmed, unexpired paid plan',async t=>{
 const now=Date.now();
 t.mock.timers.enable({apis:['Date'],now});
 const x=fixture(),saved={token,expiresAt:now+3600000,user,scope:'device:a'};
 x.local[ACCOUNT_KEY]=saved;
 let calls=0,plan='plus',endsAt=now+60000,enabled=true;
 const client=createAccountClient(x.browser,async url=>{
   calls++;
   if(url.endsWith('/config'))return Response.json({enabled});
   if(url.endsWith('/logout'))return Response.json({ok:true});
   assert.ok(url.endsWith('/trial'));
   return Response.json({schema_version:1,eligible:false,effective_plan:plan,source:plan==='free'?'free':'subscription',
     subscription:{period_end_at:endsAt},trial:{status:'expired'}});
 });
 const bare={state:'signed-in',displayName:user.name};
 await client.billingStatus(user.id);
 const restarted=createAccountClient(x.browser,async()=>assert.fail('cache only'));
 assert.deepEqual(await restarted.localStatus(),{...bare,plan:'plus',planExpiresAt:endsAt});
 assert.doesNotMatch(JSON.stringify(x.session),new RegExp(token+'|'+user.email));
 x.local[ACCOUNT_KEY]={...saved,user:{...user,id:'other'}};
 assert.deepEqual(await restarted.localStatus(),bare);
 x.local[ACCOUNT_KEY]={...saved,scope:'device:b'};
 assert.deepEqual(await restarted.localStatus(),bare);
 x.local[ACCOUNT_KEY]=saved;
 t.mock.timers.tick(60000);
 assert.deepEqual(await restarted.localStatus(),bare);
 assert.equal(calls,2);
 plan='pro';endsAt=now+120000;
 await client.billingStatus(user.id);
 assert.equal((await client.localStatus()).plan,'pro');
 plan='free';
 await client.billingStatus(user.id);
 assert.deepEqual(await client.localStatus(),bare);
 plan='pro';
 await client.billingStatus(user.id);
 enabled=false;
 await client.billingStatus(user.id);
 assert.deepEqual(await client.localStatus(),bare);
 enabled=true;
 await client.billingStatus(user.id);
 assert.equal((await client.localStatus()).plan,'pro');
 await client.signOut();
 assert.deepEqual(x.session,{});
});

test('library header ignores late status replies, hides expired badges, and keeps the popup caption unchanged',async t=>{
 const [{JSDOM},{installAccountEntry},{readFile}]=await Promise.all([import('jsdom'),import('../src/account-entry.mjs'),import('node:fs/promises')]);
 const dom=new JSDOM(await readFile(new URL('../src/library.html',import.meta.url),'utf8'));
 const popup=new JSDOM(await readFile(new URL('../src/popup.html',import.meta.url),'utf8'));
 t.after(()=>{dom.window.close();popup.window.close();});
 const {document}=dom.window;
 const profile=document.querySelector('.activity-profile'),badge=profile.querySelector('.activity-plan');
 const now=Date.now();
 t.mock.timers.enable({apis:['Date','setTimeout'],now});
 let listener,resolveOld;
 const browser={runtime:{sendMessage:async message=>{
   assert.equal(message.type,'local-status');
   return new Promise(resolve=>{resolveOld=resolve;});
 }},storage:{onChanged:{addListener:fn=>{listener=fn;}}}};
 installAccountEntry(document,browser);
 let result={state:'signed-in',displayName:'Jin Deng',plan:'pro',planExpiresAt:now+250};
 browser.runtime.sendMessage=async()=>result;
 const update=async()=>{listener({swordlabAccountCredential:{}},'local');await new Promise(resolve=>setImmediate(resolve));};
 await update();
 resolveOld({state:'signed-in',displayName:'Former'});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(profile.hidden,false);
 assert.equal(profile.querySelector('strong').textContent,'Jin Deng');
 assert.equal(profile.querySelector('.activity-initials').textContent,'JD');
 assert.equal(badge.hidden,false);
 assert.equal(badge.textContent,'PRO');
 t.mock.timers.tick(251);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(badge.hidden,true);
 result={state:'signed-in',displayName:'读者',plan:'plus',planExpiresAt:now+50000};
 await update();
 assert.equal(profile.querySelector('.activity-initials').textContent,'读');
 assert.equal(badge.textContent,'PLUS');
 result={state:'signed-out'};
 await update();
 assert.equal(profile.hidden,true);
 assert.equal(profile.textContent,'');
 result={state:'signed-in',displayName:'Jin Deng'};
 installAccountEntry(popup.window.document,browser);
 await new Promise(resolve=>setImmediate(resolve));
 const entry=popup.window.document.querySelector('[data-account-entry]');
 assert.equal(entry.querySelector('.account-entry-label').textContent,'账号');
 assert.equal(entry.querySelector('.activity-profile').hidden,false);
 assert.equal(entry.querySelector('.activity-initials').textContent,'JD');
 assert.ok(entry.querySelector('svg'));
 assert.doesNotMatch(entry.textContent,/Jin/);
});
