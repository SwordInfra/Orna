import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { renameRecord, enrollBook, touchTrackedBook, addReadingSeconds } from '../src/core.mjs';
import { createBackup, mergeBackup } from '../src/backup.mjs';
import { createAddCategoryMenu } from '../src/library-add-ui.mjs';
import { createReadingStatusMenu } from '../src/reading-status-ui.mjs';

const shelves = [{id:'reading',name:'未分类'},{id:'ai',name:'AI'}];
const book = {id:'b',tracked:true,kind:'web',type:'online',url:'https://example.org/a',title:'Old title',shelfId:'ai',firstOpenedAt:1,lastOpenedAt:2,openCount:3,readSeconds:123,readingStatus:'finished',finishedAt:2};

test('rename modifies only title, preserves ID, history, status and existing backup policy',()=>{
  const books = [book];
  const updated = renameRecord(books,'b','  我的新标题  ');
  assert.deepEqual(updated,[{...book,title:'我的新标题'}]);
  assert.equal(book.title,'Old title');
  assert.equal(renameRecord(updated,'b','我的新标题'),updated);
  const reopened = addReadingSeconds(touchTrackedBook(updated,book.url,50),book.url,30);
  assert.equal(enrollBook(reopened,{url:book.url,kind:'web',title:'Original page title'},60,'reading').book.title,'我的新标题');
  const backup = createBackup({books:updated,shelves});
  assert.equal(mergeBackup({books:[],shelves},backup).books[0].title,'我的新标题');
  assert.equal(mergeBackup({books:updated,shelves},createBackup({books,shelves})).books[0].title,'我的新标题');
  for (const invalid of ['', '  ', null, 'a'.repeat(1025)]) assert.throws(()=>renameRecord(books,'b',invalid));
  assert.throws(()=>renameRecord(books,'missing','New'));
  assert.throws(()=>renameRecord([{...book,tracked:false}],'b','New'));
});

test('full add page starts with opened pages; link mode and category menu are not redundant forms',async()=>{
  const doc=new JSDOM(await readFile('src/library.html','utf8')).window.document;
  assert.equal(doc.querySelector('#add-category-picker'),null);
  assert.equal(doc.querySelector('#opened-pdfs').hidden,false);
  assert.equal(doc.querySelector('#add-link-fields').hidden,true);
  assert.equal(doc.querySelectorAll('[data-add-method]').length,2);
  assert.ok(doc.querySelector('#link-kind'));
});
test('one add button opens categories; existing category selection and inline new category commit directly',async()=>{
  const doc=new JSDOM('<main></main>').window.document;
  const chosen=[];
  const menu=createAddCategoryMenu(doc,{getCategories:()=>shelves,onAdd:async choice=>chosen.push(choice)});
  doc.body.append(menu);
  assert.equal(menu.open,false);
  menu.querySelector('summary').click();
  assert.equal(menu.open,true);
  menu.querySelector('[data-category-id="ai"]').click();
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.deepEqual(chosen,[{shelfId:'ai'}]);
  assert.equal(menu.open,false);
  assert.equal(menu.querySelector('summary').textContent,'✓ 已添加');
  // A separate record has its own menu; a saved record cannot be added again.
  const second=createAddCategoryMenu(doc,{getCategories:()=>shelves,onAdd:async choice=>chosen.push(choice)});
  doc.body.append(second);
  second.querySelector('summary').click();
  second.querySelector('[data-new-category]').click();
  const input=second.querySelector('input');
  input.value=' 技术 ';
  second.querySelector('form').dispatchEvent(new doc.defaultView.Event('submit',{bubbles:true,cancelable:true}));
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.deepEqual(chosen,[{shelfId:'ai'},{name:'技术'}]);
});
test('record action menu exposes rename without disturbing status and removal',async()=>{
  const doc=new JSDOM('').window.document;
  let renamed=0;
  const menu=createReadingStatusMenu(doc,book,{onRename:()=>{renamed++;},onStatus:async()=>{},onRemove:async()=>{}});
  doc.body.append(menu);
  menu.querySelector('summary').click();
  menu.querySelector('[data-rename-record]').click();
  assert.equal(renamed,1);
  assert.equal(menu.open,false);
  assert.equal(menu.querySelectorAll('[data-reading-status]').length,3);
});
