import test from 'node:test';
import assert from 'node:assert/strict';
import { createAuthorization, parseCallback, createAccountClient } from '../src/account-client.mjs';

const id='a'.repeat(32), redirect='https://'+id+'.chromiumapp.org/swordlab';
test('authorization binds state, client and PKCE challenge; rejects forged callbacks', async()=>{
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
  for(const invalid of [redirect+'?state=wrong&code='+code,redirect+'?state='+auth.state+'&code=x','https://evil.test/swordlab?state='+auth.state+'&code='+code,redirect+'?state='+auth.state+'&code='+code+'&code='+code]){
    assert.throws(()=>parseCallback(invalid,auth));
  }
});
test('sign in stores only extension credential; sign out preserves records',async()=>{
  const storage={books:[{id:'original'}]};
  const calls=[];
  const chrome={runtime:{id},identity:{getRedirectURL:()=>redirect,launchWebAuthFlow:async({url})=>redirect+'?state='+new URL(url).searchParams.get('state')+'&code='+'c'.repeat(43)},storage:{local:{
    get:async key=>({[key]:storage[key]}),set:async values=>Object.assign(storage,values),remove:async key=>{delete storage[key];}
  }}};
  const fetcher=async(url,options)=>{calls.push([url,options]);if(url.endsWith('/token'))return Response.json({access_token:'t'.repeat(43),expires_at:Date.now()+50000,token_type:'Bearer'});if(url.endsWith('/me'))return Response.json({user:{id:'u',name:'Reader',email:'r@example.test'}});return Response.json({ok:true});};
  const client=createAccountClient(chrome,fetcher);
  assert.equal((await client.status()).state,'signed-out');
  assert.equal((await client.signIn()).user.name,'Reader');
  assert.equal(calls[0][1].credentials,'omit');
  assert.equal(calls[1][1].headers.Authorization,'Bearer '+'t'.repeat(43));
  assert.equal((await client.signOut()).state,'signed-out');
  assert.deepEqual(calls.map(([url])=>url), ['token','me','logout'].map(endpoint=>'https://swordlab.dev/api/orna/v1/account/'+endpoint));
  assert.deepEqual(storage,{books:[{id:'original'}]});
});

test('logout during authorization prevents a late credential from being retained',async()=>{
  const storage={};let release,entered;
  const enteredPromise=new Promise(resolve=>{entered=resolve;});
  const browser={runtime:{id},identity:{getRedirectURL:()=>redirect,launchWebAuthFlow:({url})=>new Promise(resolve=>{release=()=>resolve(redirect+'?state='+new URL(url).searchParams.get('state')+'&code='+'c'.repeat(43));entered();})},storage:{local:{
    get:async key=>({[key]:storage[key]}),set:async values=>Object.assign(storage,values),remove:async key=>{delete storage[key];}
  }}};
  let revoked=false;
  const fetcher=async url=>{
    if(url.endsWith('/token'))return Response.json({access_token:'t'.repeat(43),expires_at:Date.now()+50000,token_type:'Bearer'});
    if(url.endsWith('/logout')){revoked=true;return Response.json({ok:true});}
    throw new Error('Unexpected request');
  };
  const client=createAccountClient(browser,fetcher);
  const login=client.signIn();await enteredPromise;await client.signOut();release();
  assert.equal((await login).state,'signed-out');
  assert.equal((await client.localStatus()).state,'signed-out');
  assert.equal(revoked,true);
  assert.deepEqual(storage,{});
});

test('login exposes safe failure categories for Access redirects, invalid grants, network and browser callbacks',async()=>{
  const browser=()=>({runtime:{id},identity:{getRedirectURL:()=>redirect,launchWebAuthFlow:async({url})=>redirect+'?state='+new URL(url).searchParams.get('state')+'&code='+'c'.repeat(43)},storage:{local:{get:async()=>({}),set:async()=>{},remove:async()=>{}}}});
  for(const [fetcher,code] of [
    [async()=>new Response(null,{status:302,headers:{location:'https://example.test/private'}}),'access_redirect'],
    [async()=>({type:'opaqueredirect',status:0,ok:false}),'access_redirect'],
    [async()=>Response.json({error:'invalid_grant'},{status:400}),'invalid_grant'],
    [async()=>Response.json({error:'unavailable'},{status:503}),'service_unavailable'],
    [async()=>{throw new TypeError('sensitive network details');},'network_error'],
    [async()=>new Response('<html>login</html>',{status:200}),'invalid_response']
  ]){
    const client=createAccountClient(browser(),async(url,options)=>{assert.equal(options.redirect,'manual');return fetcher();});
    await assert.rejects(client.signIn(),{code});
  }
  const rejected=browser();rejected.identity.launchWebAuthFlow=async()=>{throw new Error('The user did not approve access.');};
  await assert.rejects(createAccountClient(rejected).signIn(),{code:'authorization_cancelled'});
  const invalid=browser();invalid.identity.launchWebAuthFlow=async()=>redirect+'?state=bad';
  await assert.rejects(createAccountClient(invalid).signIn(),{code:'invalid_callback'});
});
