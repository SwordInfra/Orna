import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { renameRecord, enrollBook, touchTrackedBook, addReadingSeconds } from '../src/core.mjs';
import { createBackup, mergeBackup } from '../src/backup.mjs';
import { createLinkAddForm } from '../src/link-add-form.mjs';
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

test('full add page defaults to online links and offers only links and local PDFs',async()=>{
  const doc=new JSDOM(await readFile('src/library.html','utf8')).window.document;
  assert.equal(doc.querySelector('#add-category-picker'),null);
  assert.equal(doc.querySelector('#opened-pdfs'),null);
  assert.equal(doc.querySelector('#add-link-fields').hidden,false);
  assert.deepEqual([...doc.querySelectorAll('[data-add-method]')].map(el=>el.dataset.addMethod),['link','local']);
  assert.equal(doc.querySelector('#link-kind'),null);
  assert.equal(doc.querySelector('#add-link-fields').tagName,'FORM');
  assert.equal(doc.querySelector('#link-submit').type,'submit');
  assert.equal(doc.querySelector('#local-pdf-field').hidden,true);
  assert.equal(doc.querySelector('#local-pdf-selection').hidden,true);
  assert.equal(doc.querySelector('#browse-local-pdf').closest('#local-pdf-field').id,'local-pdf-field');
});
test('link form selects category independently, commits once, clears successful URL and keeps failures',async()=>{
  const doc=new JSDOM(await readFile('src/library.html','utf8')).window.document;
  // jsdom has no geometry; test picker interactions outside viewport positioning.
  doc.body.classList.remove('library');
  doc.querySelector('#view-add').hidden=false;
  doc.querySelector('#add-link-fields').hidden=false;
  const calls=[],errors=[];
  let complete;
  const form=createLinkAddForm(doc,{
    getRecords:()=>[book],
    onAdd:(url,choice)=>{calls.push([url,choice]);return new Promise((resolve,reject)=>{complete={resolve,reject};});},
    onError:error=>errors.push(error.message)
  });
  form.refresh([]);
  form.refresh(shelves);
  const url=doc.querySelector('#online-url'), submit=doc.querySelector('#link-submit');
  const trigger=doc.querySelector('#link-add-menu .category-trigger');
  assert.match(trigger.textContent,/未分类/);
  const pick=id=>{trigger.click();doc.querySelector('#link-add-menu [data-option-id="'+id+'"]').click();};
  const tick=()=>new Promise(r=>setTimeout(r,0));
  pick('ai');
  assert.match(trigger.textContent,/AI/);
  assert.deepEqual(calls,[]);
  assert.equal(submit.disabled,true);
  url.value='invalid';url.dispatchEvent(new doc.defaultView.Event('input'));
  submit.click();await tick();
  assert.match(errors.at(-1),/有效/);
  url.value='https://example.org/a';url.dispatchEvent(new doc.defaultView.Event('input'));submit.click();await tick();
  assert.match(errors.at(-1),/已存在/);
  assert.equal(url.value,'https://example.org/a');
  form.setUrl('https://example.org/next.pdf');
  submit.click();
  assert.equal(submit.disabled,true);
  assert.equal(url.disabled,true);
  assert.deepEqual(calls,[['https://example.org/next.pdf',{shelfId:'ai'}]]);
  submit.click();assert.equal(calls.length,1);
  complete.resolve({added:true});await tick();
  assert.equal(url.value,'');
  assert.equal(doc.activeElement,url);
  assert.match(trigger.textContent,/AI/);
  assert.equal(submit.disabled,true);
  form.setUrl('https://example.org/failure');
  submit.click();complete.reject(new Error('write failure'));await tick();
  assert.equal(url.value,'https://example.org/failure');
  assert.match(errors.at(-1),/write failure/);
  assert.match(trigger.textContent,/AI/);
  pick('__new_category__');
  const name=doc.querySelector('#link-new-category');
  assert.equal(name.hidden,false);
  assert.equal(calls.length,2);
  submit.click();await tick();assert.equal(calls.length,2);
  name.value=' New Shelf ';
  submit.click();
  assert.deepEqual(calls.at(-1),['https://example.org/failure',{name:'New Shelf'}]);
  const category={id:'new',name:'New Shelf'};
  complete.resolve({added:true,category});await tick();
  assert.equal(url.value,'');
  assert.equal(name.hidden,true);
  assert.equal(name.value,'');
  assert.match(trigger.textContent,/New Shelf/);
  form.refresh([...shelves,category]);
  assert.match(trigger.textContent,/New Shelf/);
  form.refresh(shelves);
  assert.match(trigger.textContent,/未分类/);
});


test('local PDF mode has independent draft, durable decoded path, replace/remove and explicit add',async()=>{
  const doc=new JSDOM(await readFile('src/library.html','utf8')).window.document;
  doc.body.classList.remove('library');
  doc.querySelector('#view-add').hidden=false;
  doc.querySelector('#add-link-fields').hidden=false;
  const calls=[],errors=[];
  const form=createLinkAddForm(doc,{
    getRecords:()=>[],onAdd:async(url,choice)=>{calls.push([url,choice]);return {added:true};},
    onError:error=>errors.push(error.message)
  });
  form.refresh(shelves);
  form.setUrl('https://example.org/draft');
  form.setMode('local');
  const submit=doc.querySelector('#link-submit');
  assert.equal(doc.querySelector('#link-url-field').hidden,true);
  assert.equal(doc.querySelector('#local-pdf-field').hidden,false);
  assert.equal(submit.disabled,true);
  assert.equal(form.setLocalUrl('https://example.org/a.pdf'),false);
  assert.equal(form.setLocalUrl('file:///tmp/not-pdf.txt'),false);
  assert.equal(form.setLocalUrl('file:///tmp/My%20Book.PDF'),true);
  assert.equal(doc.querySelector('#local-pdf-name').textContent,'My Book.PDF');
  assert.equal(doc.querySelector('#local-pdf-path').textContent,'/tmp/My Book.PDF');
  assert.equal(doc.querySelector('#local-pdf-selection').hidden,false);
  assert.equal(doc.querySelector('#local-pdf-empty').hidden,true);
  assert.equal(submit.disabled,false);
  assert.deepEqual(calls,[]);
  form.setMode('link');
  assert.equal(doc.querySelector('#online-url').value,'https://example.org/draft');
  form.setMode('local');
  doc.querySelector('#remove-local-pdf').click();
  assert.equal(submit.disabled,true);
  assert.equal(doc.querySelector('#local-pdf-selection').hidden,true);
  form.setLocalUrl('file:///tmp/First.pdf');
  form.setLocalUrl('file:///tmp/Replacement.pdf');
  submit.click();
  await new Promise(r=>setTimeout(r,0));
  assert.deepEqual(calls,[['file:///tmp/Replacement.pdf',{shelfId:'reading'}]]);
  assert.equal(doc.querySelector('#local-pdf-empty').hidden,false);
  assert.equal(submit.disabled,true);
  assert.deepEqual(errors,[]);
  form.setMode('link');
  assert.equal(doc.querySelector('#online-url').value,'https://example.org/draft');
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
