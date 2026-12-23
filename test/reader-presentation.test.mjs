import test from 'node:test';
import assert from 'node:assert/strict';
import {fitReaderScale,readerDocumentTitle,readerScale} from '../src/reader/model.mjs';
import {createToolbarVisibility} from '../src/reader/toolbar.mjs';

test('fit uses the available reading width, not the unscaled PDF point width',()=>{
  assert.equal(fitReaderScale(612,1280),1240/612);
  assert.equal(fitReaderScale(612,1028),988/612);
  assert.equal(fitReaderScale(612,390),350/612);
  assert.ok(fitReaderScale(300,1600)>3);
});
test('book title wins; filename is decoded without exposing the signed query or storage host',()=>{
  const url='https://abc.r2.cloudflarestorage.com/private/%E5%AE%89%E9%98%B3%20%E7%BA%AA%E5%BF%B5%E7%89%88.pdf?signature=fixture#page=79';
  assert.equal(readerDocumentTitle(url,'安阳'), '安阳');
  assert.equal(readerDocumentTitle(url), '安阳 纪念版');
  assert.equal(readerDocumentTitle('https://example.test/'), 'PDF');
  assert.equal(readerDocumentTitle(url,'  '), '安阳 纪念版');
});
test('toolbar hides after inactivity, reveals near the top, stays while interacting and cancels on dispose',()=>{
  let held=false,visible,job;const changes=[];
  const bar=createToolbarVisibility({setVisible:v=>{visible=v;changes.push(v)},isHeld:()=>held,schedule:fn=>{job=()=>{job=undefined;fn();};return 1},cancel:()=>{job=undefined}});
  bar.show();assert.equal(visible,true);job();assert.equal(visible,false);
  held=true;bar.show();assert.equal(visible,true);assert.equal(job,undefined);
  held=false;bar.release();assert.ok(job);job();assert.equal(visible,false);
  bar.show();bar.close();assert.equal(job,undefined);
  assert.deepEqual(changes,[true,false,true,false,true]);
});

test('automatic reading size preserves margins and a document-relative maximum; width remains explicit',()=>{
  assert.equal(readerScale('auto',612,792,1600,900),2);
  assert.equal(readerScale('auto',612,792,1100,800),935/612);
  assert.equal(readerScale('auto',612,792,390,800),350/612);
  assert.equal(readerScale('auto',792,612,1600,900),Math.min(1560/792,856/612,2));
  assert.equal(readerScale('width',612,792,1600,900),1560/612);
  assert.equal(readerScale('page',612,792,1600,900),856/792);
  assert.equal(readerScale('auto',300,500,1600,900),2);
  assert.ok(readerScale('auto',612,792,1100,800)<readerScale('width',612,792,1100,800));
});
