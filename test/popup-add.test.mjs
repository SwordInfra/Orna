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
  assert.equal(doc.querySelector('#current-kind').tagName,'SPAN');
  assert.equal(doc.querySelector('#link-kind'),null);
});
test('auto-detect by path suffix and ignore obsolete type overrides',()=>{
  const tab={id:7,url:'https://example.org/article',title:'Article'};
  assert.equal(resolveAddTarget({mode:'current',tab}).kind,'web');
  assert.equal(resolveAddTarget({mode:'current',tab,currentKind:'pdf'}).kind,'web');
  assert.equal(resolveAddTarget({mode:'link',url:'https://example.org/test.pdf'}).kind,'pdf');
  assert.equal(resolveAddTarget({mode:'link',url:'https://example.org/test.pdf',linkKind:'web'}).kind,'pdf');
  assert.equal(resolveAddTarget({mode:'link',url:'https://example.org/download?file=a.pdf',linkKind:'pdf'}).kind,'web');
  assert.deepEqual(resolveAddTarget({mode:'link',url:'https://example.org/A.PDF?token=1#page=3'}),{url:'https://example.org/A.PDF?token=1',kind:'pdf'});
  assert.equal(resolveAddTarget({mode:'link',url:'https://example.org/a.pdf/view'}).kind,'web');
  assert.equal(resolveAddTarget({mode:'link',url:'file:///tmp/a.pdf'}),null);
  assert.equal(resolveAddTarget({mode:'current',tab:{url:'chrome://extensions'}}),null);
});
test('the chosen mode alone determines enrollment and new category is atomic',()=>{
  const tab={id:7,url:'https://example.org/article',title:'Article'};
  const current=resolveAddTarget({mode:'current',tab,url:'https://elsewhere.org/'});
  assert.deepEqual(buildAddAction({target:current,mode:'current',tabId:7,category:'ai'}),{type:'enroll-current',params:{tabId:7,expectedUrl:current.url,shelfId:'ai'}});
  const pdf=resolveAddTarget({mode:'current',tab:{url:'https://example.org/file.pdf#page=2'}});
  assert.deepEqual(buildAddAction({target:pdf,mode:'current',tabId:7,category:NEW_CATEGORY,name:'PDF'}),
    {type:'create-category-and-enroll',params:{tabId:7,expectedUrl:'https://example.org/file.pdf',name:'PDF'}});
  const target=resolveAddTarget({mode:'link',tab,url:'https://example.org/test.pdf'});
  assert.deepEqual(buildAddAction({target,mode:'link',tabId:7,category:NEW_CATEGORY,name:' AI '}),{type:'create-category-and-enroll',params:{url:target.url,name:'AI'}});
  assert.throws(()=>buildAddAction({target,mode:'link',category:NEW_CATEGORY,name:'  '}));
});

test('link mode cannot be clicked before the popup has registered its handlers',async()=>{
  const {readFile}=await import('node:fs/promises');
  const html=await readFile('src/popup.html','utf8');
  assert.match(html,/<button id="add-mode-toggle"[^>]*\bdisabled\b/);
});
