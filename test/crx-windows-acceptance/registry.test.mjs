import test from 'node:test';
import assert from 'node:assert/strict';
import {registryPlan} from './windows.mjs';
const nonce='a'.repeat(32),account='b'.repeat(32),id='c'.repeat(32);
const meta={browser:'edge',id,r2Account:account,url:'https://assets.swordlab.dev/orna/crx-ci/'+nonce+'/',installUrl:'https://swordlab.dev/products/orna/download/ci/'+nonce+'/'};
meta.source=meta.installUrl+'*';
meta.assetSource=meta.url+'*';
meta.r2Source='https://'+account+'.r2.cloudflarestorage.com/swordlab-downloads/orna/crx-ci/'+nonce+'/*';
test('registry plan only authorizes one disposable identity and three exact fixture sources',()=>{
 assert.deepEqual(registryPlan(meta),{ExtensionInstallSources:[meta.source,meta.assetSource,meta.r2Source],ExtensionInstallAllowlist:[id]});
 for(const bad of [{...meta,id:'*'},{...meta,browser:'chrome'},{...meta,source:'https://*/*'},{...meta,r2Source:'https://evil.test/*'},{...meta,url:'https://assets.swordlab.dev/orna/crx/'}])assert.throws(()=>registryPlan(bad));
});
