import test from 'node:test';
import assert from 'node:assert/strict';
import { COVER_RENDERER_VERSION, shouldRecoverCover, cloudCoverPresentation } from '../src/cover-state.mjs';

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

test('a known cloud thumbnail has a download-only presentation unless sync is disabled',()=>{
  const pdf={kind:'pdf',cloudPdfMetadata:{coverId:'cloud-id'}};
  assert.equal(cloudCoverPresentation(pdf,undefined,'orna_cloud'),'downloading');
  assert.equal(cloudCoverPresentation(pdf,{state:'permission-required'},'orna_cloud'),'downloading');
  assert.equal(cloudCoverPresentation(pdf,{state:'error'},'orna_cloud'),'downloading');
  assert.equal(cloudCoverPresentation(pdf,{state:'download-error'},'orna_cloud'),'download-error');
  assert.equal(cloudCoverPresentation(pdf,undefined,'off'),null);
  assert.equal(cloudCoverPresentation({kind:'web',cloudPdfMetadata:pdf.cloudPdfMetadata},undefined,'orna_cloud'),null);
  assert.equal(cloudCoverPresentation({kind:'pdf'},undefined,'orna_cloud'),null);
});
