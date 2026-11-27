import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { renameRecord, enrollBook, touchTrackedBook, addReadingSeconds } from '../src/core.mjs';
import { createBackup, mergeBackup } from '../src/backup.mjs';
import { createAddCategoryMenu } from '../src/library-add-ui.mjs';
import { createReadingStatusMenu, createMenuSafeRender } from '../src/reading-status-ui.mjs';
import { createEditableTitle } from '../src/rename-ui.mjs';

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
  assert.equal(doc.querySelector('#link-kind'),null);
  assert.deepEqual([...doc.querySelector('.link-add-actions').children].map(el=>el.id),['link-add-menu','online-url','browse-local-pdf']);
});
test('link menu can show categories before URL entry; validation occurs only when adding',async()=>{
  const doc=new JSDOM('<main></main>').window.document;
  const source=await readFile('src/library.js','utf8');
  const linkConfig=source.slice(source.indexOf('const linkMenu=createAddCategoryMenu'),source.indexOf("$('#link-add-menu').append(linkMenu)"));
  assert.doesNotMatch(linkConfig,/canOpen:.*linkDescriptor/);
  assert.match(linkConfig,/if\(!descriptor\)/);
  let valid=false;
  const chosen=[],errors=[];
  const menu=createAddCategoryMenu(doc,{
    getCategories:()=>shelves,
    onAdd:async choice=>{if(!valid)throw new Error('Invalid URL');chosen.push(choice);},
    onError:error=>errors.push(error.message)
  });
  doc.body.append(menu);
  menu.querySelector('summary').click();
  assert.equal(menu.open,true);
  assert.deepEqual([...menu.querySelectorAll('[data-category-id]')].map(el=>el.dataset.categoryId),['reading','ai']);
  assert.ok(menu.querySelector('[data-new-category]'));
  menu.querySelector('[data-category-id="ai"]').click();
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.deepEqual(errors,['Invalid URL']);
  assert.deepEqual(chosen,[]);
  assert.equal(menu.querySelector('summary').getAttribute('aria-disabled'),'false');
  valid=true;
  menu.querySelector('summary').click();
  menu.querySelector('[data-category-id="ai"]').click();
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.deepEqual(chosen,[{shelfId:'ai'}]);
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
test('pencil edits in place, Enter saves, Escape and blur cancel, IME Enter does not save',async()=>{
  const doc=new JSDOM('').window.document;
  const calls=[];
  const root=createEditableTitle(doc,book,{onSave:async title=>calls.push(title),titleClass:'record-title'});
  doc.body.append(root);
  const pencil=root.querySelector('.title-edit-button');
  const key=(input,key,extra={})=>input.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...extra}));
  pencil.click();
  let input=root.querySelector('input');
  assert.equal(input.value,'Old title');
  input.value=' 中文 ';
  key(input,'Enter',{isComposing:true});
  assert.deepEqual(calls,[]);
  key(input,'Enter');
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.deepEqual(calls,['中文']);
  assert.equal(root.querySelector('.record-title').textContent,'中文');
  pencil.click();
  input=root.querySelector('input'); input.value='discard';
  key(input,'Escape');
  assert.equal(root.querySelector('.record-title').textContent,'中文');
  pencil.click();
  input=root.querySelector('input');input.value='also discard';input.blur();
  assert.equal(root.querySelector('input').hidden,true);
  assert.deepEqual(calls,['中文']);
});
test('invalid titles do not save and background refresh cannot interrupt editing',async()=>{
  const doc=new JSDOM('').window.document;
  let renders=0,calls=0;
  const render=createMenuSafeRender(doc,()=>renders++);
  const root=createEditableTitle(doc,book,{onSave:async()=>calls++});
  doc.body.append(root);
  root.querySelector('.title-edit-button').click();
  const input=root.querySelector('input');
  input.value='  ';
  input.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
  assert.equal(calls,0);
  render();render();
  assert.equal(renders,0);
  input.value='draft';
  input.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(renders,1);
  const menu=createReadingStatusMenu(doc,book,{onStatus:async()=>{},onRemove:async()=>{}});
  assert.equal(menu.querySelector('[data-rename-record]'),null);
  assert.equal(menu.querySelectorAll('[data-reading-status]').length,3);
});
