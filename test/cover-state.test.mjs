import test from 'node:test';
import assert from 'node:assert/strict';
import { COVER_RENDERER_VERSION, shouldRecoverCover } from '../src/cover-state.mjs';

test('interrupted and pre-fix cover jobs can recover; new failures do not spin', () => {
  assert.equal(shouldRecoverCover(undefined), true);
  assert.equal(shouldRecoverCover({state: 'rendering'}), true);
  assert.equal(shouldRecoverCover({state: 'error'}), true);
  assert.equal(shouldRecoverCover({state: 'error', rendererVersion: COVER_RENDERER_VERSION}), false);
  assert.equal(shouldRecoverCover({state: 'ready'}), false);
  assert.equal(shouldRecoverCover({state: 'ready'}, {missing: true}), true);
  assert.equal(shouldRecoverCover({state: 'permission-required'}), true);
});

test('legacy cached thumbnails missing a total are parsed once',()=>{
  assert.equal(shouldRecoverCover({state:'ready',rendererVersion:2},{missingPageCount:true}),true);
  assert.equal(shouldRecoverCover({state:'ready',rendererVersion:COVER_RENDERER_VERSION},{missingPageCount:true}),false);
});

test('Safari retries only the previous unsupported-renderer failure',async()=>{
  const {needsSafariCoverRetry}=await import('../src/cover-state.mjs');
  for(const state of ['error','web-fallback']){
    assert.equal(needsSafariCoverRetry({state,rendererVersion:COVER_RENDERER_VERSION,error:'Cover rendering is not supported by this browser yet'}),true);
    assert.equal(needsSafariCoverRetry({state,rendererVersion:COVER_RENDERER_VERSION,error:'PDF parse failed'}),false);
  }
  assert.equal(needsSafariCoverRetry({state:'ready',error:'Cover rendering is not supported by this browser yet'}),false);
});
