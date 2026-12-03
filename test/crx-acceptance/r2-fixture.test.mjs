import test from 'node:test';
import assert from 'node:assert/strict';
import {fixtureSpec,fixtureFiles,updateXml,verifyDownload} from './r2-fixture.mjs';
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
