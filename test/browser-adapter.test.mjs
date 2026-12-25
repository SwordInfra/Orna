import test from 'node:test';
import assert from 'node:assert/strict';
import {extensionSettingsUrl,hasFileSchemeAccess} from '../src/browser/identity.mjs';

test('only the extension settings destination depends on browser identity',async()=>{
  for(const [ua,scheme] of [['Chrome/158.0 Edg/158.0','edge'],['Chrome/158.0','chrome']]){
    assert.equal(extensionSettingsUrl('a/b',ua),scheme+'://extensions/?id=a%2Fb');
  }
  assert.equal(await hasFileSchemeAccess({}),false);
  for(const allowed of [true,false])
    assert.equal(await hasFileSchemeAccess({extension:{isAllowedFileSchemeAccess:async()=>allowed}}),allowed);
});
