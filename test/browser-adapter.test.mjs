import test from 'node:test';
import assert from 'node:assert/strict';
import {getBrowserAdapter} from './legacy-native/browser/index.mjs';

test('shared settings routing and explicit native progress capabilities', () => {
  for (const [ua,scheme,hasNativeProgress] of [
    ['Mozilla Chrome/158.0 Edg/158.0','edge',true],
    ['Mozilla Chrome/158.0','chrome',false],
    ['','chrome',false],
  ]) {
    const adapter=getBrowserAdapter(ua);
    assert.equal(adapter.extensionSettingsUrl('a/b'),scheme+'://extensions/?id=a%2Fb');
    assert.equal(Boolean(adapter.nativeProgress),hasNativeProgress);
  }
});

test('Edge adapter exposes the existing private key and capture operations', () => {
  const native=getBrowserAdapter('Edg/158.0').nativeProgress;
  const url='file:///home/dj/wl-edge-probe.FneK6K/progress-test.pdf';
  assert.equal(native.recordKey(url),'GM2DQOJSGE3DOMJY');
  const book={id:'a',url,tracked:true,kind:'pdf'};
  assert.deepEqual([...native.keys([book])],[native.recordKey(url)]);
  const next=native.apply([book],new Map([[native.recordKey(url),{page:8,stamp:1}]]),10);
  assert.deepEqual(next[0].progress,{version:2,page:8,updatedAt:10,operationAt:10});
  assert.equal(typeof native.discover,'function');
  assert.equal(typeof native.read,'function');
  assert.equal(typeof native.prepareHandoff,'function');
});

test('only the supported native and visual progress adapters are exposed',async()=>{
  const {hasFileSchemeAccess}=await import('../src/browser/identity.mjs');
  for(const ua of ['Chrome/158.0','Chrome/158.0 Edg/158.0']){
    assert.deepEqual(Object.keys(getBrowserAdapter(ua)).sort(),['extensionSettingsUrl','nativeProgress','visualProgress']);
  }
  assert.equal(await hasFileSchemeAccess({}),false);
  assert.equal(await hasFileSchemeAccess({extension:{isAllowedFileSchemeAccess:async()=>true}}),true);
  assert.equal(await hasFileSchemeAccess({extension:{isAllowedFileSchemeAccess:async()=>false}}),false);
});
