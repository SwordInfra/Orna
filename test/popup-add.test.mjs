import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { resolveAddTarget, buildAddAction, NEW_CATEGORY } from '../src/popup-add.mjs';

test('default popup hides other-link form and has exactly one primary add button',async()=>{
  const doc=new JSDOM(await readFile('src/popup.html','utf8')).window.document;
  assert.equal(doc.querySelector('#current-file').hidden,false);
  assert.equal(doc.querySelector('#link-fields').hidden,true);
  assert.equal(doc.querySelectorAll('#view-add .primary').length,1);
  assert.equal(doc.querySelector('#new-category-name').hidden,true);
  assert.equal(doc.querySelector('#add-mode-toggle').textContent.trim(),'添加其他链接');
  assert.ok(doc.querySelector('#current-kind'));
  assert.ok(doc.querySelector('#link-kind'));
});
test('auto-detect PDFs and permit explicit override on suffixless URLs',()=>{
  const tab={id:7,url:'https://example.org/article',title:'Article'};
  assert.equal(resolveAddTarget({mode:'current',tab}).kind,'web');
  assert.equal(resolveAddTarget({mode:'current',tab,currentKind:'pdf'}).kind,'pdf');
  assert.equal(resolveAddTarget({mode:'link',url:'https://example.org/test.pdf'}).kind,'pdf');
  assert.equal(resolveAddTarget({mode:'link',url:'https://example.org/test.pdf',linkKind:'web'}).kind,'web');
  assert.equal(resolveAddTarget({mode:'link',url:'file:///tmp/a.pdf'}),null);
  assert.equal(resolveAddTarget({mode:'current',tab:{url:'chrome://extensions'}}),null);
});
test('the chosen mode alone determines enrollment and new category is atomic',()=>{
  const tab={id:7,url:'https://example.org/article',title:'Article'};
  const current=resolveAddTarget({mode:'current',tab,url:'https://elsewhere.org/'});
  assert.deepEqual(buildAddAction({target:current,mode:'current',tabId:7,category:'ai'}),{type:'enroll-current',params:{tabId:7,kind:'web',shelfId:'ai'}});
  const target=resolveAddTarget({mode:'link',tab,url:'https://example.org/test.pdf'});
  assert.deepEqual(buildAddAction({target,mode:'link',tabId:7,category:NEW_CATEGORY,name:' AI '}),{type:'create-category-and-enroll',params:{...target,name:'AI'}});
  assert.throws(()=>buildAddAction({target,mode:'link',category:NEW_CATEGORY,name:'  '}));
});
