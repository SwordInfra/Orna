import test from 'node:test';
import assert from 'node:assert/strict';
import {getBrowserAdapter} from '../src/browser/index.mjs';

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
  assert.deepEqual(next[0].progress,{version:2,page:8,updatedAt:10});
  assert.equal(typeof native.discover,'function');
  assert.equal(typeof native.read,'function');
  assert.equal(typeof native.prepareHandoff,'function');
});

test('macOS Safari is isolated from Chromium private capabilities', async () => {
  const {browserKind,hasFileSchemeAccess}=await import('../src/browser/identity.mjs');
  const ua='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.3.1 Safari/605.1.15';
  assert.equal(browserKind(ua),'safari');
  assert.equal(browserKind('Mozilla Chrome/158.0 Safari/537.36'),'chrome');
  assert.equal(browserKind('Mozilla Chrome/158.0 Safari/537.36 Edg/158.0'),'edge');
  assert.equal(browserKind('Mozilla iPhone Version/26.3 Safari/605.1.15'),'chrome');
  const adapter=getBrowserAdapter(ua);
  assert.equal(adapter.extensionSettingsUrl('id'),null);
  assert.equal(adapter.nativeProgress,null);
  assert.equal(adapter.visualProgress,null);
  assert.equal(typeof adapter.geometryProgress,'function');
  assert.equal(typeof adapter.confirmedProgress,'function');
  assert.equal(typeof adapter.accountAuthorization,'function');
  assert.equal(getBrowserAdapter('Chrome/158.0').accountAuthorization,null);
  assert.equal(getBrowserAdapter('Edg/158.0').accountAuthorization,null);
  assert.equal(getBrowserAdapter('Chrome/158.0').confirmedProgress,null);
  assert.equal(getBrowserAdapter('Edg/158.0').confirmedProgress,null);
  assert.equal(getBrowserAdapter('Chrome/158.0').geometryProgress,null);
  assert.equal(getBrowserAdapter('Edg/158.0').geometryProgress,null);
  assert.equal(await hasFileSchemeAccess({}),false);
  assert.equal(await hasFileSchemeAccess({extension:{isAllowedFileSchemeAccess:async()=>true}}),true);
  assert.equal(await hasFileSchemeAccess({extension:{isAllowedFileSchemeAccess:async()=>false}}),false);
});
