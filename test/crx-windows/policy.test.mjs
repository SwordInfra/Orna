import test from 'node:test';
import assert from 'node:assert/strict';
import {windowsPolicy} from './policy.mjs';
const nonce='a'.repeat(32),account='b'.repeat(32),prefix='orna/crx-ci/'+nonce+'/',url='https://assets.swordlab.dev/'+prefix,installUrl='https://swordlab.dev/products/orna/download/ci/'+nonce+'/';
const meta={id:'c'.repeat(32),browser:'edge',versions:['0.0.58','0.0.59'],r2Account:account,url,installUrl,source:installUrl+'*',assetSource:url+'*',r2Source:'https://'+account+'.r2.cloudflarestorage.com/swordlab-downloads/'+prefix+'*'};
test('only exact fixture sources and disposable identity are authorized',()=>{
 assert.deepEqual(windowsPolicy(meta),{browser:'edge',ExtensionInstallSources:[meta.source,meta.assetSource,meta.r2Source],ExtensionInstallAllowlist:[meta.id]});
 for(const bad of [{source:'*'},{assetSource:'https://assets.swordlab.dev/*'},{r2Source:'https://evil.test/*'},{id:'bad'},{url:'https://assets.swordlab.dev/orna/crx/'}])assert.throws(()=>windowsPolicy({...meta,...bad}));
});
