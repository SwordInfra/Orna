import test from 'node:test';
import assert from 'node:assert/strict';
import {openProductionSession} from './production-cloud-auth.mjs';
const id='a'.repeat(32),token='b'.repeat(43),code='c'.repeat(43);
const email='acceptance@example.invalid',password='test-fixture-password';
function fake({mode='orna_cloud',failPath}={}){
  const calls=[];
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
    if(path.endsWith('/settings'))return Response.json({user_id:'test-user',sync_mode:mode});
    if(path.endsWith('/progress/pull'))return Response.json({records:[{key:body.keys[0],page:7,revision:1}]});
    if(path.endsWith('/account/logout'))return Response.json({});
    assert.fail('Unexpected path '+path);
  };
  return {fetcher,calls};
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
