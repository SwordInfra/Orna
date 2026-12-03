import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';

test('record view keeps sidebar navigation and all filters outside the scrolling record region',async()=>{
  const doc=new JSDOM(await readFile('src/library.html','utf8')).window.document;
  const controls=doc.querySelector('#records-header');
  const scroll=doc.querySelector('#records-scroll');
  assert.ok(controls);
  assert.ok(scroll);
  assert.equal(doc.querySelector('#summary'),null,'reading-view counts replace the redundant header summary');
  assert.equal(controls.parentElement,scroll.parentElement);
  for(const selector of ['#reading-views','#category-filter','#search','#source-filter']) {
    assert.ok(controls.querySelector(selector),selector);
  }
  assert.equal(doc.querySelector('.records-intro'),null);
  const nav=doc.querySelector('.library-tabs');
  const settings=doc.querySelector('#view-settings');
  assert.equal(nav.parentElement,controls.parentElement.parentElement);
  assert.ok(settings.hidden);
  for(const selector of ['#export-backup','#backup-info','#import-backup','#backup-file','#backup-status']) {
    assert.ok(settings.querySelector(selector),selector);
    assert.equal(controls.querySelector(selector),null);
  }
  assert.equal(doc.querySelector('#view-add .page-intro'),null);
  for(const selector of ['#records','#pagination','#records-status']) assert.ok(scroll.querySelector(selector),selector);
  assert.equal(scroll.getAttribute('tabindex'),'0');
  assert.equal(doc.querySelector('#view-add').contains(scroll),false);
  const css=await readFile('src/styles.css','utf8');
  assert.match(css,/\.library-tabs\s*\{[^}]*flex-direction:\s*column/);
  assert.match(css,/\.records-scroll\s*\{[^}]*overflow-y:\s*auto/);
  assert.match(css,/\.records-header\s*\{[^}]*flex-shrink:\s*0/);
  const js=await readFile('src/library.js','utf8');
  assert.doesNotMatch(js,/\$\('#reading-views'\)\.scrollIntoView/);
});

test('export is silent on success and shows only a temporary error toast',async()=>{
  const html=await readFile('src/library.html','utf8');
  const doc=new JSDOM(html).window.document;
  const toast=doc.querySelector('#export-error');
  assert.ok(toast?.hidden);
  assert.equal(toast.getAttribute('role'),'alert');
  const js=await readFile('src/library.js','utf8');
  const handler=js.slice(js.indexOf("$('#export-backup').addEventListener"),js.indexOf("$('#import-backup').addEventListener"));
  assert.doesNotMatch(handler,/records-status|备份已生成/);
  assert.match(handler,/showExportError/);
});

test('all full-library views share the original centered maximum width',async()=>{
  const css=await readFile('src/styles.css','utf8');
  assert.match(css,/\.library-main\s*\{[^}]*max-width:\s*1180px/);
  assert.match(css,/\.library-main\s*\{[^}]*margin:\s*0 auto/);
  const doc=new JSDOM(await readFile('src/library.html','utf8')).window.document;
  for(const selector of ['.library-tabs','#view-records','#view-add','#view-settings']) {
    assert.equal(doc.querySelector(selector).parentElement,doc.querySelector('.library-main'));
  }
});


test('add and records cards share one outer inset, with desktop navigation aligned to the card top',async()=>{
  const css=await readFile('src/styles.css','utf8');
  assert.match(css,/\.library #view-records:not\(\[hidden\]\),\s*\.library #view-add:not\(\[hidden\]\)\s*\{[^}]*margin:\s*16px 0 16px 8px/);
  assert.match(css,/\.library #view-add:not\(\[hidden\]\)\s*\{[^}]*padding:\s*0/);
  assert.doesNotMatch(css,/\.library-add-panel\s*\{[^}]*max-width:\s*660px/);
  assert.match(css,/\.library-tabs\s*\{[^}]*padding:\s*16px 14px/);
});

test('library startup does not expose the internal legacy quarantine notice',async()=>{
  const js=await readFile('src/library.js','utf8');
  assert.doesNotMatch(js,/legacy-recovery-ui|installLegacyRecoveryNotice/);
});
