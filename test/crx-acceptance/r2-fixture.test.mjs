import test from 'node:test';
import assert from 'node:assert/strict';
import {fixtureSpec,fixtureFiles,forEachFixture,updateXml,verifyDownload} from './r2-fixture.mjs';
const account='a'.repeat(32),nonce='b'.repeat(32),base='https://assets.swordlab.dev/orna/crx-ci/'+nonce+'/';
const meta={url:base,installUrl:'https://swordlab.dev/products/orna/download/ci/'+nonce+'/',id:'a'.repeat(32),versions:['0.0.57','0.0.58','0.0.59','0.0.60','0.0.61','0.0.62'],browser:'edge',r2Account:account};
test('fixtures cannot address production, arbitrary keys or alternate domains',()=>{
 const spec=fixtureSpec(meta);assert.equal(spec.prefix,'orna/crx-ci/'+nonce+'/');
 assert.deepEqual(fixtureFiles(spec),[...meta.versions.map(v=>'Orna-'+v+'.crx'),'Orna-edge.mobileconfig','update.xml','install.json']);
 assert.match(updateXml(spec,spec.versions[1]),/codebase="https:\/\/assets.swordlab.dev\/orna\/crx-ci\//);
 for(const url of ['https://assets.swordlab.dev/orna/crx/','https://evil.test/orna/crx-ci/'+nonce+'/','https://assets.swordlab.dev/orna/crx-ci/'+nonce+'/?foo=bar'])assert.throws(()=>fixtureSpec({...meta,url}));
 assert.throws(()=>updateXml(spec,'../x'));
});
test('preflight checks exact account/key, redirect, final MIME, filename and bytes',async()=>{
 const spec=fixtureSpec(meta),name='Orna-0.0.57.crx',data=Buffer.from('test');
 const signed='https://'+account+'.r2.cloudflarestorage.com/swordlab-downloads/'+spec.prefix+name+'?X-Amz-Expires=600&X-Amz-Signature='+'c'.repeat(64)+'&X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Date=20261202T000000Z&X-Amz-Credential=abc&X-Amz-SignedHeaders=host';
 let calls=0;
 const fetcher=async(url,opts)=>{calls++;if(calls===1){assert.equal(opts.redirect,'manual');return new Response(null,{status:307,headers:{location:signed}});}assert.equal(url,signed);assert.equal(opts.redirect,'error');return new Response(data,{headers:{'content-type':'application/x-chrome-extension','content-disposition':'attachment; filename='+name}});};
 assert.deepEqual(await verifyDownload(spec,name,data,fetcher),data);assert.equal(calls,2);
 for(const location of [signed.replace(account,'d'.repeat(32)),signed.replace(name,'private.pem'),signed.replace('600','900')])await assert.rejects(verifyDownload(spec,name,data,async()=>new Response(null,{status:307,headers:{location}})),/redirect/i);
});

test('exactly six strictly increasing versions, no duplicates or partial fixture cleanup',()=>{
 const spec=fixtureSpec(meta);
 assert.equal(fixtureFiles(spec).length,9);
 for(const versions of [meta.versions.slice(0,2),[...meta.versions].reverse(),[...meta.versions.slice(0,5),meta.versions[0]],[...meta.versions,'0.0.63']])assert.throws(()=>fixtureSpec({...meta,versions}));
});

test('fixture transport retries only bounded transient failures, never retries integrity or authorization failures',async()=>{
 const {retryFixtureTransport}=await import('./r2-fixture.mjs');
 const pause=async()=>{};
 let calls=0;
 const transient=()=>new TypeError('fetch failed',{cause:{code:'UND_ERR_CONNECT_TIMEOUT'}});
 assert.equal(await retryFixtureTransport('test transport',async()=>{
  if(++calls<3)throw transient();
  return 'ok';
 },{pause}), 'ok');
 assert.equal(calls,3);
 calls=0;
 await assert.rejects(retryFixtureTransport('test transport',async()=>{calls++;throw transient();},{pause}),/test transport.*3 attempts/);
 assert.equal(calls,3);
 for(const error of [new Error('R2 fixture content mismatch'),new Error('HTTP 403'),new TypeError('bad URL'),new TypeError('fetch failed',{cause:{code:'CERT_HAS_EXPIRED'}})]){
  calls=0;
  await assert.rejects(retryFixtureTransport('test transport',async()=>{calls++;throw error;},{pause}),e=>e===error);
  assert.equal(calls,1);
 }
});

test('fixture batches overlap at most three independent operations and drain before failing',async()=>{
 const names=fixtureFiles(fixtureSpec(meta)),done=[];
 let active=0,peak=0;
 await forEachFixture(names,async name=>{
  peak=Math.max(peak,++active);
  await new Promise(resolve=>setImmediate(resolve));
  done.push(name);active--;
 });
 assert.equal(peak,3);
 assert.deepEqual(done.sort(),[...names].sort());
 const started=[],finished=[];
 await assert.rejects(forEachFixture(names,async name=>{
  started.push(name);
  if(name===names[0])throw Error('PUT rejected');
  await new Promise(resolve=>setImmediate(resolve));
  finished.push(name);
 }),/PUT rejected/);
 assert.deepEqual(started,names.slice(0,3));
 assert.deepEqual(finished,names.slice(1,3));
});

test('fixture cleanup retries only the exact disposable object and reports permanent failures',async()=>{
 const {cleanupFixtureObjects}=await import('./r2-fixture.mjs');
 const spec=fixtureSpec(meta),calls=[];
 const failed=fixtureFiles(spec)[0];
 await cleanupFixtureObjects(spec,async(name)=>{
  calls.push(name);
  if(name===failed&&calls.filter(v=>v===name).length===1)throw new Error('temporary CLI failure');
 },{pause:async()=>{}});
 assert.deepEqual(calls.sort(),[failed,...fixtureFiles(spec)].sort());
 const permanent=[];
 await assert.rejects(cleanupFixtureObjects(spec,async name=>{
  permanent.push(name);
  if(name===failed)throw new Error('permanent CLI failure');
 },{pause:async()=>{}}),/cleanup incomplete.*Orna-0\.0\.57\.crx/);
 assert.deepEqual(permanent.sort(),[failed,failed,...fixtureFiles(spec)].sort());
});

test('signed fixture verification reacquires a redirect after a transient R2 response but rejects invalid bytes and forbidden access immediately',async()=>{
 const spec=fixtureSpec(meta),name='Orna-0.0.57.crx',data=Buffer.from('test');
 const signed='https://'+account+'.r2.cloudflarestorage.com/swordlab-downloads/'+spec.prefix+name+'?X-Amz-Expires=600&X-Amz-Signature='+'c'.repeat(64)+'&X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Date=20261202T000000Z&X-Amz-Credential=abc&X-Amz-SignedHeaders=host';
 const headers={'content-type':'application/x-chrome-extension','content-disposition':'attachment; filename='+name};
 const redirect=()=>new Response(null,{status:307,headers:{location:signed}});
 const retryOptions={pause:async()=>{}};
 let first=0,second=0;
 assert.deepEqual(await verifyDownload(spec,name,data,async url=>{
  if(url===spec.url+name){first++;return redirect();}
  assert.equal(url,signed);
  if(++second===1)return new Response(null,{status:503});
  return new Response(data,{headers});
 },retryOptions),data);
 assert.equal(first,2);assert.equal(second,2);
 for(const response of [()=>new Response(null,{status:403}),()=>new Response(Buffer.from('bad!'),{headers})]){
  first=0;second=0;
  await assert.rejects(verifyDownload(spec,name,data,async url=>{
   if(url===spec.url+name){first++;return redirect();}
   second++;return response();
  },retryOptions));
  assert.equal(first,1);assert.equal(second,1);
 }
});

test('fixture PUT retries the identical object on CLI timeout or opaque failure, and stops on success',async()=>{
 const {putFixtureObject}=await import('./r2-fixture.mjs');
 const spec=fixtureSpec(meta),name=fixtureFiles(spec)[2],calls=[];
 const execute=(s,n,command,args)=>{
  calls.push({prefix:s.prefix,n,command,args});
  if(calls.length===1)throw Object.assign(new Error('timeout'),{code:'ETIMEDOUT'});
  if(calls.length===2)throw Object.assign(new Error('CLI failed'),{status:1});
 };
 await putFixtureObject(spec,name,'/tmp/same.crx',{execute,pause:async()=>{}});
 assert.equal(calls.length,3);
 assert.deepEqual(calls[0],calls[1]);assert.deepEqual(calls[1],calls[2]);
 assert.equal(calls[0].prefix,spec.prefix);assert.equal(calls[0].n,name);assert.equal(calls[0].command,'put');
 assert.ok(calls[0].args.includes('/tmp/same.crx'));
});

test('fixture PUT rejects invalid names, never retries known authorization failures and fails after bounded transient attempts without exposing CLI output',async()=>{
 const {putFixtureObject}=await import('./r2-fixture.mjs');
 const spec=fixtureSpec(meta),name=fixtureFiles(spec)[0];
 let count=0;
 await assert.rejects(putFixtureObject(spec,'../production.crx','/tmp/file',{execute:()=>count++,pause:async()=>{}}),/Invalid fixture object/);
 assert.equal(count,0);
 for(const status of [401,403]){
  count=0;
  await assert.rejects(putFixtureObject(spec,name,'/tmp/file',{execute:()=>{
   count++;throw Object.assign(new Error('secret raw diagnostic'),{stderr:Buffer.from('HTTP '+status+' secret credential'),status:1});
  },pause:async()=>{}}),e=>e.message.includes('HTTP '+status)&&!e.message.includes('secret'));
  assert.equal(count,1);
 }
 count=0;
 await assert.rejects(putFixtureObject(spec,name,'/tmp/file',{execute:()=>{
  count++;throw Object.assign(new Error('secret raw diagnostic'),{code:'ETIMEDOUT'});
 },pause:async()=>{}}),e=>/3 attempts.*ETIMEDOUT/.test(e.message)&&!e.message.includes('secret'));
 assert.equal(count,3);
});
