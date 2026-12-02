import test from 'node:test';
import assert from 'node:assert/strict';
import {openProductionSession} from './production-cloud-auth.mjs';
const id='a'.repeat(32),token='b'.repeat(43),code='c'.repeat(43);
const email='acceptance@example.invalid',password='test-fixture-password';
function fake({mode='orna_cloud',failPath,policy={},conflicts=0}={}){
  const calls=[],writes=[];
  let settings={user_id:'test-user',sync_mode:mode,sync_local_pdfs:false,store_online_pdfs:false,online_pdf_preference:'source',updated_at:10,...policy};
  let challenge;
  const fetcher=async(url,opts)=>{
    const path=new URL(url).pathname;
    assert.equal(new URL(url).origin,'https://swordlab.dev');
    assert.equal(opts.redirect,'error');
    const body=opts.body?JSON.parse(opts.body):null;
    calls.push(path);
    if(path===failPath)return new Response(null,{status:403});
    if(path==='/api/auth/sign-in/email'){
      assert.deepEqual(body,{email,password});
      return Response.json({}, {headers:{'set-cookie':'session=fixture; HttpOnly; Secure'}});
    }
    if(path==='/api/account/authorize'){
      assert.equal(opts.headers.Cookie,'session=fixture');
      assert.equal(body.client_id,id);
      challenge=body.code_challenge;
      const callback=new URL(body.redirect_uri);
      callback.searchParams.set('state',body.state);callback.searchParams.set('code',code);
      return Response.json({redirect:callback.href});
    }
    if(path==='/api/orna/v1/account/token'){
      assert.equal(body.code,code);
      const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(body.code_verifier));
      assert.equal(Buffer.from(hash).toString('base64url'),challenge);
      return Response.json({access_token:token,expires_at:Date.now()+60000,token_type:'Bearer'});
    }
    if(path==='/api/auth/sign-out'){
      assert.equal(opts.headers.Cookie,'session=fixture');return Response.json({});
    }
    assert.equal(opts.headers.Authorization,'Bearer '+token);
    if(path.endsWith('/account/me'))return Response.json({user:{id:'test-user'}});
    if(path.endsWith('/settings')){
      if(!body)return Response.json(settings);
      writes.push(body);
      assert.equal(body.sync_mode,'orna_cloud');
      assert.equal(body.expected_updated_at,settings.updated_at);
      if(body.store_online_pdfs!==settings.store_online_pdfs||body.online_pdf_preference!==settings.online_pdf_preference)assert.equal(body.sync_local_pdfs,settings.sync_local_pdfs);
      if(conflicts-->0){settings={...settings,sync_local_pdfs:true,updated_at:settings.updated_at+1};return new Response(null,{status:409});}
      const {expected_updated_at,...patch}=body;
      settings={...settings,...patch,updated_at:expected_updated_at+1};
      return Response.json(settings);
    }
    if(path.endsWith('/progress/pull'))return Response.json({records:[{key:body.keys[0],page:7,revision:1}]});
    if(path.endsWith('/account/logout'))return Response.json({});
    assert.fail('Unexpected path '+path);
  };
  return {fetcher,calls,writes};
}
test('production test session uses real auth protocol and cleans up both sessions',async()=>{
  const s=fake(), session=await openProductionSession({email,password,clientId:id,fetcher:s.fetcher});
  assert.equal(session.userId,'test-user');assert.equal(session.token,token);
  assert.equal((await session.pull('d'.repeat(43))).page,7);
  await session.close();
  assert.deepEqual(s.calls.slice(-2),['/api/orna/v1/account/logout','/api/auth/sign-out']);
});
test('disabled account or auth error fails closed and revokes issued credentials',async()=>{
  const s=fake({mode:'off'});
  await assert.rejects(openProductionSession({email,password,clientId:id,fetcher:s.fetcher}),/must be verified/);
  assert.deepEqual(s.calls.slice(-2),['/api/orna/v1/account/logout','/api/auth/sign-out']);
  const f=fake({failPath:'/api/account/authorize'});
  await assert.rejects(openProductionSession({email,password,clientId:id,fetcher:f.fetcher}),/HTTP 403/);
  assert.equal(f.calls.at(-1),'/api/auth/sign-out');
});

test('online PDF test settings use CAS, preserve unrelated switches and skip redundant writes',async()=>{
  const f=fake({conflicts:1}),s=await openProductionSession({email,password,clientId:id,fetcher:f.fetcher});
  assert.deepEqual(await s.ensureOnlinePdfStorage(),{online:true,preference:'cloud'});
  assert.equal(f.writes.length,2);
  assert.equal(f.writes[1].sync_local_pdfs,true);
  assert.equal(f.writes[1].expected_updated_at,11);
  await s.ensureOnlinePdfStorage();assert.equal(f.writes.length,2);
  await s.close();
});
test('already configured account needs no settings mutation',async()=>{
  const f=fake({policy:{store_online_pdfs:true,online_pdf_preference:'cloud'}}),s=await openProductionSession({email,password,clientId:id,fetcher:f.fetcher});
  assert.deepEqual(await s.ensureOnlinePdfStorage(),{online:true,preference:'cloud'});
  assert.equal(f.writes.length,0);await s.close();
});

test('local PDF scenario enables only local storage and preserves online preferences',async()=>{
  const f=fake({policy:{store_online_pdfs:true,online_pdf_preference:'source'}}),s=await openProductionSession({email,password,clientId:id,fetcher:f.fetcher});
  assert.deepEqual(await s.ensureLocalPdfStorage(),{local:true});
  assert.deepEqual(f.writes,[{sync_mode:'orna_cloud',sync_local_pdfs:true,store_online_pdfs:true,online_pdf_preference:'source',expected_updated_at:10}]);
  await s.ensureLocalPdfStorage();assert.equal(f.writes.length,1);await s.close();
});

test('Off acceptance authenticates only an already-Off account and never changes settings',async()=>{
  const f=fake({mode:'off'});
  const s=await openProductionSession({email,password,clientId:id,fetcher:f.fetcher,expectedMode:'off'});
  assert.equal((await s.settings()).sync_mode,'off');
  await assert.rejects(s.ensureLocalPdfStorage(),/Off/);
  await assert.rejects(s.ensureOnlinePdfStorage(),/Off/);
  assert.equal(f.writes.length,0);await s.close();
  const cloud=fake();
  await assert.rejects(openProductionSession({email,password,clientId:id,fetcher:cloud.fetcher,expectedMode:'off'}),/must be verified/);
  assert.equal(cloud.writes.length,0);
});
