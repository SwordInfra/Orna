import test from 'node:test';
import assert from 'node:assert/strict';
import {createAccountClient,createAuthorization,parseCallback,ACCOUNT_KEY} from '../src/account-client.mjs';
import {createSafariAuthFlow,SAFARI_CLIENT,SAFARI_REDIRECT,SAFARI_AUTH_KEY} from '../src/browser/safari-auth.mjs';

function setup(){
  const local={},session={},tabs=new Map([[1,{id:1,url:'safari-web-extension://test/src/account.html',active:true,windowId:2}]]);
  const event=()=>({listeners:[],addListener(fn){this.listeners.push(fn);},emit(...args){for(const fn of this.listeners)fn(...args);}});
  const store=data=>({get:async key=>({[key]:structuredClone(data[key])}),set:async patch=>Object.assign(data,structuredClone(patch)),remove:async key=>{delete data[key];}});
  let id=8,exchanges=0,logins=0;
  const api={runtime:{id:'test',getURL:p=>'safari-web-extension://test/'+p},storage:{local:store(local),session:store(session)},tabs:{
    onUpdated:event(),onRemoved:event(),create:async({url})=>{const tab={id:id++,url,windowId:2};tabs.set(tab.id,tab);return {...tab};},
    get:async id=>{if(!tabs.has(id))throw Error('closed');return {...tabs.get(id)};},
    query:async()=>[...tabs.values()].map(t=>({...t})),
    update:async(id,patch)=>{Object.assign(tabs.get(id),patch);return {...tabs.get(id)};},
    remove:async id=>{tabs.delete(id);api.tabs.onRemoved.emit(id);}
  }};
  const fetcher=async(url,options)=>{
    if(url.endsWith('/token')){
      exchanges++;const body=JSON.parse(options.body);
      assert.equal(body.client_id,SAFARI_CLIENT);assert.equal(body.redirect_uri,SAFARI_REDIRECT);
      assert.equal(body.code,'c'.repeat(43));assert.match(body.code_verifier,/^[A-Za-z0-9_-]{43}$/);
      return Response.json({access_token:'t'.repeat(43),token_type:'Bearer',expires_at:Date.now()+50000});
    }
    if(url.endsWith('/me'))return Response.json({user:{id:'u',name:'Reader',email:'reader@example.test'}});
    if(url.endsWith('/logout'))return Response.json({ok:true});
    throw Error('unexpected request');
  };
  const client=()=>createAccountClient(api,fetcher,{tabAuth:createSafariAuthFlow(api),onLogin:()=>logins++});
  const callback=auth=>SAFARI_REDIRECT+'#'+new URLSearchParams({code:'c'.repeat(43),state:auth.state});
  return {api,local,session,tabs,client,callback,exchanges:()=>exchanges,logins:()=>logins};
}
async function waitFor(predicate){for(let i=0;i<100;i++){if(predicate())return;await new Promise(r=>setTimeout(r,5));}assert.fail('condition not reached');}

test('fixed Safari fragment is validated separately from Chromium query callback',async()=>{
  const auth=await createAuthorization(SAFARI_CLIENT,SAFARI_REDIRECT,{fragment:true});
  const hash='#'+new URLSearchParams({code:'c'.repeat(43),state:auth.state});
  assert.equal(parseCallback(SAFARI_REDIRECT+hash,auth),'c'.repeat(43));
  for(const url of [SAFARI_REDIRECT+'?'+hash.slice(1),SAFARI_REDIRECT+'?x=1'+hash,SAFARI_REDIRECT+hash+'&code='+'c'.repeat(43),SAFARI_REDIRECT+'#state=bad&code='+'c'.repeat(43),'https://evil.test/'+hash])assert.throws(()=>parseCallback(url,auth));
});
test('Safari opens one consent tab, survives worker restart and resumes the account page on success',async()=>{
  const s=setup();const first=s.client();
  assert.equal((await first.signIn({tabId:1})).state,'authorizing');
  assert.equal((await first.status()).state,'authorizing');
  assert.equal((await first.signIn({tabId:1})).state,'authorizing');
  const flow=s.session[SAFARI_AUTH_KEY],tab=s.tabs.get(flow.tabId);
  assert.equal(s.tabs.size,2);
  assert.equal(new URL(tab.url).searchParams.get('client_id'),SAFARI_CLIENT);
  assert.equal(s.local[ACCOUNT_KEY],undefined);
  // Simulate termination of the original service worker.
  s.api.tabs.onUpdated.listeners=[];s.api.tabs.onRemoved.listeners=[];
  const resumed=s.client();
  const url=s.callback(flow.auth);
  s.tabs.set(99,{id:99,url});
  s.api.tabs.onUpdated.emit(99,{url},{id:99,url});
  await new Promise(r=>setTimeout(r,15));assert.equal(s.exchanges(),0);
  tab.url=url;s.api.tabs.onUpdated.emit(tab.id,{url},{...tab});
  await waitFor(()=>s.logins()===1&&s.tabs.get(1)?.url.endsWith('library.html#signed-in'));
  assert.equal(s.exchanges(),1);
  assert.equal(s.session[SAFARI_AUTH_KEY],undefined);
  assert.equal(s.tabs.has(tab.id),false);
  assert.equal((await resumed.status()).state,'signed-in');
});
test('cancel and expiry invalidate pending Safari transactions without storing credentials',async()=>{
  const s=setup(),client=s.client();
  await client.signIn({tabId:1});
  let flow=s.session[SAFARI_AUTH_KEY];
  await client.signOut();
  assert.equal(s.session[SAFARI_AUTH_KEY],undefined);
  assert.equal((await client.status()).state,'signed-out');
  await client.signIn({tabId:1});flow=s.session[SAFARI_AUTH_KEY];
  flow.expiresAt=Date.now()-1;
  assert.equal((await client.status()).state,'signed-out');
  assert.equal(s.exchanges(),0);
});
test('state mismatch in the correct Safari tab cannot exchange a code',async()=>{
  const s=setup(),client=s.client();await client.signIn({tabId:1});
  const flow=s.session[SAFARI_AUTH_KEY],tab=s.tabs.get(flow.tabId);
  tab.url=SAFARI_REDIRECT+'#code='+'c'.repeat(43)+'&state=wrong';
  s.api.tabs.onUpdated.emit(tab.id,{url:tab.url},{...tab});
  await waitFor(()=>!s.session[SAFARI_AUTH_KEY]);
  assert.equal(s.exchanges(),0);assert.equal(s.local[ACCOUNT_KEY],undefined);
});

test('a foreign callback arriving concurrently cannot suppress the initiated callback',async()=>{
  const s=setup(),client=s.client();await client.signIn({tabId:1});
  const flow=s.session[SAFARI_AUTH_KEY],tab=s.tabs.get(flow.tabId),url=s.callback(flow.auth);
  s.tabs.set(99,{id:99,url});tab.url=url;
  s.api.tabs.onUpdated.emit(99,{url},{id:99,url});
  s.api.tabs.onUpdated.emit(tab.id,{url},{...tab});
  s.api.tabs.onUpdated.emit(tab.id,{url},{...tab});
  await waitFor(()=>s.logins()===1);
  assert.equal(s.exchanges(),1);
});
test('a callback loaded while the worker was asleep is recovered on restart',async()=>{
  const s=setup();await s.client().signIn({tabId:1});
  const flow=s.session[SAFARI_AUTH_KEY];
  s.api.tabs.onUpdated.listeners=[];s.api.tabs.onRemoved.listeners=[];
  s.tabs.get(flow.tabId).url=s.callback(flow.auth);
  const client=s.client();
  await waitFor(()=>s.logins()===1);
  assert.equal((await client.status()).state,'signed-in');
});
test('closing the authorization tab clears the pending transaction',async()=>{
  const s=setup(),client=s.client();await client.signIn({tabId:1});
  await s.api.tabs.remove(s.session[SAFARI_AUTH_KEY].tabId);
  await waitFor(()=>!s.session[SAFARI_AUTH_KEY]);
  assert.equal((await client.status()).state,'signed-out');
});
