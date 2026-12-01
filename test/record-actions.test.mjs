import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {createRecordReadActions} from '../src/record-actions.mjs';
import {createReadingStatusMenu} from '../src/reading-status-ui.mjs';

test('cover and read button use the same action, preserve cover retries and suppress concurrent opens', async () => {
  const doc=new JSDOM('').window.document;
  const cover=doc.createElement('div');
  const retry=doc.createElement('button'); retry.textContent='retry'; cover.append(retry);
  let opens=0, retries=0, release;
  retry.onclick=()=>retries++;
  const {coverLink,button}=createRecordReadActions(doc,{title:'PDF',url:'https://example.org/a.pdf'},cover,()=>{opens++;return new Promise(resolve=>release=resolve);});
  doc.body.append(coverLink,button);
  assert.equal(button.textContent,'阅读');
  const shortcut=coverLink.querySelector('.cover-read');
  retry.click(); assert.equal(retries,1); assert.equal(opens,0);
  shortcut.click(); button.click(); assert.equal(opens,1);
  release(); await new Promise(resolve=>setTimeout(resolve,0));
  button.click(); assert.equal(opens,2); release();
});
test('web and PDF share read labels; missing local files retain relink label', () => {
  const doc=new JSDOM('').window.document;
  for(const book of [{title:'Web',url:'https://example.org/'},{title:'PDF',url:'file:///a.pdf'},{title:'Missing'}]){
    const {button}=createRecordReadActions(doc,book,doc.createElement('div'),()=>{});
    assert.equal(button.textContent,book.url?'阅读':'重新关联 PDF');
  }
});
test('status dropdown and more menu are distinct and current derived status is selected', () => {
  const doc=new JSDOM('').window.document;
  const book={title:'test',readSeconds:400};
  const status=createReadingStatusMenu(doc,book,{onStatus:()=>{}});
  const more=createReadingStatusMenu(doc,book,{onRemove:()=>{},onRelink:()=>{}});
  assert.equal(status.querySelector('summary .reading-state').textContent,'阅读中');
  assert.equal(status.querySelector('.selected').dataset.readingStatus,'reading');
  assert.equal(status.querySelector('.danger'),null);
  assert.equal(more.querySelector('[data-reading-status]'),null);
  assert.ok(more.querySelector('[data-relink-pdf]'));
  assert.ok(more.querySelector('.danger'));
});
