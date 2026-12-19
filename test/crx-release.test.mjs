import test from 'node:test';
import assert from 'node:assert/strict';
import {releaseMetadata,updateXML,parseUpdateXML,publishCRX,PROFILE_NAMES,CRX_BASE,requestPublic} from '../scripts/crx-release.mjs';
const id='a'.repeat(32),hash='b'.repeat(64),version='0.0.57';
const meta=()=>releaseMetadata({id,sha256:hash,version,size:1024});
test('strict update XML binds one stable identity and immutable package URL',()=>{
 const value=meta(),xml=updateXML(value);
 assert.deepEqual(parseUpdateXML(xml,id),{id,version,sha256:hash,key:value.key,url:CRX_BASE+'releases/'+hash+'/Orna-'+version+'.crx'});
 for(const invalid of [xml.replace(id,'c'.repeat(32)),xml.replace('assets.swordlab.dev','evil.example'),xml.replace(version,'../x'),xml.replace('</gupdate>','<app/></gupdate>'),'<!DOCTYPE x>'+xml])
  assert.throws(()=>parseUpdateXML(invalid,id));
 for(const args of [{id:'bad'},{sha256:'bad'},{version:'../x'},{size:0}])assert.throws(()=>releaseMetadata({...value,...args}));
});
test('publish verifies artifacts on public origin before pointer, rejects rollback and same-version identity changes',async()=>{
 const trace=[];
 const fixture={release:meta(),archive:'package',profiles:{edge:'edge-profile',chrome:'chrome-profile'},feed:'feed',current:async()=>null,
  put:async x=>trace.push('put:'+x.key),verifyPublic:async x=>trace.push('verify:'+x.key)};
 assert.equal(await publishCRX(fixture),'publish');
 const archive=meta().key;
 assert.deepEqual(trace,['put:'+archive,'verify:'+archive,...PROFILE_NAMES.flatMap(p=>['put:'+p.key,'verify:'+p.key]),'put:orna/crx/update.xml','verify:orna/crx/update.xml']);
 trace.length=0;
 assert.equal(await publishCRX({...fixture,current:async()=>({version,id,sha256:hash})}),'skip');
 assert.deepEqual(trace,[]);
 await assert.rejects(publishCRX({...fixture,current:async()=>({version:'0.0.58',id,sha256:hash})}),/downgrade/);
 await assert.rejects(publishCRX({...fixture,current:async()=>({version,id,sha256:'c'.repeat(64)})}),/immutable/);
 await assert.rejects(publishCRX({...fixture,current:async()=>({version:'0.0.56',id:'c'.repeat(32),sha256:hash})}),/identity/);
 trace.length=0;
 await assert.rejects(publishCRX({...fixture,verifyPublic:async()=>{throw Error('unreachable')}}),/unreachable/);
 assert.deepEqual(trace,['put:'+archive]);
});
test('pointer change during staging stops publication',async()=>{
 let checks=0;
 const writes=[];
 await assert.rejects(publishCRX({release:meta(),archive:'package',profiles:{edge:'a',chrome:'b'},feed:'feed',
 current:async()=>++checks===1?null:{version:'0.0.58',id,sha256:hash},put:async x=>writes.push(x.key),verifyPublic:async()=>{}}),/changed/);
 assert.ok(!writes.includes('orna/crx/update.xml'));
});

test('public CRX verification follows exactly one account-bound presigned R2 redirect',async()=>{
 const account='a'.repeat(32),key=meta().key,seen=[];
 const dest='https://'+account+'.r2.cloudflarestorage.com/swordlab-downloads/'+key+'?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=test&X-Amz-Date=20261202T010000Z&X-Amz-SignedHeaders=host&X-Amz-Expires=600&X-Amz-Signature='+'b'.repeat(64);
 const fetcher=async(url,opts)=>{seen.push([url,opts.redirect]);return seen.length===1?new Response(null,{status:307,headers:{location:dest}}):new Response('crx');};
 assert.equal(await (await requestPublic(key,{account,fetcher})).text(),'crx');
 assert.deepEqual(seen,[['https://assets.swordlab.dev/'+key,'manual'],[dest,'error']]);
 for(const bad of [dest.replace(account,'c'.repeat(32)),dest.replace('swordlab-downloads','orna-storage'),dest.replace('600','3600'),dest.replace('/Orna-0.0.57.crx','/other.crx')]){
  let count=0;
  await assert.rejects(requestPublic(key,{account,fetcher:async()=>{count++;return new Response(null,{status:307,headers:{location:bad}})}}),/Invalid R2 redirect/);
  assert.equal(count,1);
 }
 await assert.rejects(requestPublic(key,{account,fetcher:async()=>new Response('proxied')}),/Expected signed R2 redirect/);
 assert.equal((await requestPublic(key,{account,fetcher:async()=>new Response(null,{status:404})})).status,404);
 assert.equal(await (await requestPublic('orna/crx/update.xml',{account,fetcher:async()=>new Response('xml')})).text(),'xml');
});

test('production release publishes and verifies both browser profiles before the update pointer',async()=>{
 const trace=[];
 assert.deepEqual(PROFILE_NAMES.map(p=>p.browser),['edge','chrome']);
 const fixture={release:meta(),archive:'package',profiles:{edge:'edge-profile',chrome:'chrome-profile'},feed:'feed',current:async()=>null,
  put:async x=>{assert.ok(x.file);trace.push(x.key);},verifyPublic:async()=>{}};
 await publishCRX(fixture);
 assert.deepEqual(trace,[meta().key,'orna/crx/profiles/Orna-edge.mobileconfig','orna/crx/profiles/Orna-chrome.mobileconfig','orna/crx/update.xml']);
 trace.length=0;
 await assert.rejects(publishCRX({...fixture,profiles:{edge:'edge-profile'}}),/profile/i);
 assert.deepEqual(trace,[]);
});


test('private installation profile verification uses only the authenticated R2 endpoint',async()=>{
 const {requestReleaseObject}=await import('../scripts/crx-release.mjs');
 const account='a'.repeat(32),token='fixture-token',key=PROFILE_NAMES[0].key,calls=[];
 const fetcher=async(url,options)=>{calls.push({url:String(url),options});return new Response('profile');};
 assert.equal(await (await requestReleaseObject(key,{account,token,fetcher})).text(),'profile');
 assert.equal(calls.length,1);
 assert.equal(calls[0].url,'https://api.cloudflare.com/client/v4/accounts/'+account+'/r2/buckets/swordlab-downloads/objects/'+key);
 assert.equal(calls[0].options.headers.Authorization,'Bearer '+token);
 assert.equal(calls[0].options.redirect,'error');
 await assert.rejects(requestReleaseObject(key,{account,token:'',fetcher}),/credentials/);
 calls.length=0;
 await requestReleaseObject('orna/crx/update.xml',{account,token,fetcher});
 assert.equal(calls[0].url,'https://assets.swordlab.dev/orna/crx/update.xml');
 assert.equal(calls[0].options.headers,undefined);
});
