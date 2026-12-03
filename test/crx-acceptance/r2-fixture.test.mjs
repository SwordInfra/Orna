import test from 'node:test';
import assert from 'node:assert/strict';
import {fixtureSpec,fixtureFiles,updateXml,verifyDownload,installDescriptor} from './r2-fixture.mjs';
const account='a'.repeat(32),nonce='b'.repeat(32),base='https://assets.swordlab.dev/orna/crx-ci/'+nonce+'/';
const meta={url:base,installUrl:'https://swordlab.dev/products/orna/download/ci/'+nonce+'/',id:'a'.repeat(32),versions:['0.0.57','0.0.58','0.0.59'],browser:'edge',r2Account:account};
test('fixtures cannot address production, arbitrary keys or alternate domains',()=>{
 const spec=fixtureSpec(meta);assert.equal(spec.prefix,'orna/crx-ci/'+nonce+'/');
 assert.deepEqual(fixtureFiles(spec),['Orna-0.0.57.crx','Orna-0.0.58.crx','Orna-0.0.59.crx','Orna-edge.mobileconfig','update.xml','install.json']);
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

test('direct overwrite advertises only the exact third version via install descriptor, never the update feed',()=>{
 const spec=fixtureSpec(meta);
 assert.deepEqual(installDescriptor(spec,spec.versions[2]),{initial:'0.0.59',browser:'edge'});
 assert.throws(()=>installDescriptor(spec,'0.0.60'));
 assert.throws(()=>fixtureSpec({...meta,versions:['0.0.57','0.0.58','0.0.58']}));
 assert.throws(()=>fixtureSpec({...meta,versions:['0.0.57','0.0.59','0.0.58']}));
});
