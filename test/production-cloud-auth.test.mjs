import test from 'node:test';
import assert from 'node:assert/strict';
import {openProductionSession,scenarioSettings,assertScenarioSettings} from './production-cloud-auth.mjs';
const id='a'.repeat(32),token='b'.repeat(43),code='c'.repeat(43),refresh='r'.repeat(43),deviceId='fixture-device';
const email='acceptance@example.invalid',password='test-fixture-password';
function fake({mode='orna_cloud',failPath,policy={},conflicts=0,plan='pro'}={}){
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
      assert.equal(body.session_version,2);
      const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(body.code_verifier));
      assert.equal(Buffer.from(hash).toString('base64url'),challenge);
      return Response.json({access_token:token,refresh_token:refresh,device_id:deviceId,expires_at:Date.now()+60000,token_type:'Bearer',user:{id:'test-user',name:'Reader',email}});
    }
    if(path==='/api/auth/sign-out'){
      assert.equal(opts.headers.Cookie,'session=fixture');return Response.json({});
    }
    assert.equal(opts.headers.Authorization,'Bearer '+token);
    if(path.endsWith('/account/me'))return Response.json({user:{id:'test-user',name:'Reader',email}});
    if(path.endsWith('/billing/entitlements'))return Response.json({schema_version:1,effective_plan:plan,entitlements:{capabilities:{cloud_sync:plan!=='free',online_pdf_storage:plan!=='free',local_pdf_storage:plan==='pro'}}});
    if(path.endsWith('/settings')){
      if(!body)return Response.json(settings);
      writes.push(body);
      assert.ok(['orna_cloud','off'].includes(body.sync_mode));
      if(body.sync_mode==='off'){assert.equal(settings.sync_mode,'orna_cloud');assert.equal(body.confirm_disable,true);}
      assert.equal(body.expected_updated_at,settings.updated_at);
      if(conflicts-->0){settings={...settings,sync_local_pdfs:true,updated_at:settings.updated_at+1};return new Response(null,{status:409});}
      const {expected_updated_at,confirm_disable,...patch}=body;
      settings={...settings,...patch,updated_at:expected_updated_at+1};
      return Response.json(settings);
    }
    if(path.endsWith('/progress/pull'))return Response.json({records:[{key:body.keys[0],page:7,revision:1}]});
    if(path.endsWith('/account/logout')){assert.deepEqual(body,{client_id:id,refresh_token:refresh});return Response.json({});}
    assert.fail('Unexpected path '+path);
  };
  return {fetcher,calls,writes};
}
test('production test session uses real auth protocol and cleans up both sessions',async()=>{
  const s=fake(), session=await openProductionSession({email,password,clientId:id,fetcher:s.fetcher});
  assert.equal(session.userId,'test-user');assert.equal(session.token,token);
  assert.deepEqual(session.credential,{token,expiresAt:session.expiresAt,refreshToken:refresh,deviceId,scope:'device:'+deviceId,user:{id:'test-user',name:'Reader',email}});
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

test('each scenario has a complete explicit policy',()=>{
  const expected={
    progress:['orna_cloud',false,false,'source'],
    library_storage:['orna_cloud',false,true,'cloud'],
    local_pdf_storage:['orna_cloud',true,false,'source'],
    cloud_upgrade:['orna_cloud',true,true,'cloud'],
    off_upgrade:['off',false,false,'source']
  };
  for(const [scenario,values] of Object.entries(expected)){
    assert.deepEqual(Object.values(scenarioSettings(scenario)),values);
    assertScenarioSettings(scenario,scenarioSettings(scenario));
    assert.throws(()=>assertScenarioSettings(scenario,{...scenarioSettings(scenario),sync_local_pdfs:!values[1]}));
  }
  assert.throws(()=>scenarioSettings('unknown'));
});
test('coordinator sets full policy with CAS; browser sessions cannot mutate it',async()=>{
  const f=fake({conflicts:1,policy:{sync_local_pdfs:true,store_online_pdfs:true,online_pdf_preference:'cloud'}});
  const s=await openProductionSession({email,password,clientId:id,fetcher:f.fetcher,expectedMode:'any'});
  const saved=await s.configureScenario('progress');
  assertScenarioSettings('progress',saved);
  assert.equal(f.writes.length,2);
  assert.deepEqual(f.writes[1],{...scenarioSettings('progress'),expected_updated_at:11});
  await s.configureScenario('progress');assert.equal(f.writes.length,2);
  await s.close();
  const runner=await openProductionSession({email,password,clientId:id,fetcher:f.fetcher});
  await assert.rejects(runner.configureScenario('off_upgrade'),/coordinator/);
  assert.equal(f.writes.length,2);await runner.close();
});
test('same account switches Cloud to Off then explicitly sets next Cloud scenario',async()=>{
  const f=fake({policy:{sync_local_pdfs:true,store_online_pdfs:true,online_pdf_preference:'cloud'}});
  const s=await openProductionSession({email,password,clientId:id,fetcher:f.fetcher,expectedMode:'any'});
  assertScenarioSettings('off_upgrade',await s.configureScenario('off_upgrade'));
  assert.deepEqual(f.writes[0],{...scenarioSettings('off_upgrade'),expected_updated_at:10,confirm_disable:true});
  await s.configureScenario('off_upgrade');assert.equal(f.writes.length,1);
  assertScenarioSettings('local_pdf_storage',await s.configureScenario('local_pdf_storage'));
  assert.deepEqual(f.writes[1],{...scenarioSettings('local_pdf_storage'),expected_updated_at:11});
  await s.close();
});
test('Off with stale preferences is normalized through an explicit Cloud then Off transition',async()=>{
  const f=fake({mode:'off',policy:{store_online_pdfs:true,online_pdf_preference:'cloud'}});
  const s=await openProductionSession({email,password,clientId:id,fetcher:f.fetcher,expectedMode:'any'});
  assertScenarioSettings('off_upgrade',await s.configureScenario('off_upgrade'));
  assert.deepEqual(f.writes.map(x=>x.sync_mode),['orna_cloud','off']);
  assert.equal(f.writes[1].confirm_disable,true);
  await s.close();
});
test('Off browser acceptance only reads an already-Off account',async()=>{
  const f=fake({mode:'off'});
  const s=await openProductionSession({email,password,clientId:id,fetcher:f.fetcher,expectedMode:'off'});
  assertScenarioSettings('off_upgrade',await s.settings());
  await assert.rejects(s.configureScenario('progress'),/coordinator/);
  assert.equal(f.writes.length,0);await s.close();
  const cloud=fake();
  await assert.rejects(openProductionSession({email,password,clientId:id,fetcher:cloud.fetcher,expectedMode:'off'}),/must be verified/);
  assert.equal(cloud.writes.length,0);
});

test('production acceptance pins the configured public signing identity, not a legacy test ID',async()=>{
  const {generateKeyPairSync,createHash}=await import('node:crypto');
  const {publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
  const der=publicKey.export({format:'der',type:'spki'}),key=der.toString('base64');
  const expected=createHash('sha256').update(der).digest('hex').slice(0,32).replace(/[0-9a-f]/g,c=>String.fromCharCode(97+parseInt(c,16)));
  const {productionAcceptanceIdentity}=await import('./production-cloud-auth.mjs');
  const env={ORNA_CRX_PUBLIC_KEY:key,ORNA_CRX_EXTENSION_ID:expected};
  assert.deepEqual(productionAcceptanceIdentity(env),{id:expected,key});
  assert.throws(()=>productionAcceptanceIdentity({}),/identity/i);
  assert.throws(()=>productionAcceptanceIdentity({...env,ORNA_CRX_EXTENSION_ID:'a'.repeat(32)}),/identity/i);
  assert.throws(()=>productionAcceptanceIdentity({...env,ORNA_CRX_PUBLIC_KEY:'not a key'}),/identity/i);
});


test('local archive preparation rejects Plus before changing any settings',async()=>{
  const f=fake({plan:'plus'});
  const s=await openProductionSession({email,password,clientId:id,fetcher:f.fetcher,expectedMode:'any'});
  await assert.rejects(s.configureScenario('local_pdf_storage'),/requires Pro.*Plus/i);
  await assert.rejects(s.configureScenario('cloud_upgrade'),/requires Pro.*Plus/i);
  assert.equal(f.writes.length,0);
  assertScenarioSettings('library_storage',await s.configureScenario('library_storage'));
  assert.equal(f.writes.length,1);
  await s.close();
});

test('Free cannot prepare cloud acceptance; malformed entitlement fails closed',async()=>{
  for(const [plan,message] of [['free',/requires Plus or Pro.*Free/i],['unknown',/Invalid production entitlement/]]){
    const f=fake({plan});
    const s=await openProductionSession({email,password,clientId:id,fetcher:f.fetcher,expectedMode:'any'});
    await assert.rejects(s.configureScenario('progress'),message);
    assert.equal(f.writes.length,0);
    await s.close();
  }
});
