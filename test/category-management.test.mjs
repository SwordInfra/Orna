import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { renameCategory, deleteCategory, categoryCounts } from '../src/category-management.mjs';
import { createOptionPicker } from '../src/categories.mjs';
const shelves=[{id:'reading',name:'未分类'},{id:'a',name:'AI'},{id:'b',name:'工作'}];
const books=[{id:'1',shelfId:'a',tracked:true,readSeconds:99,readingStatus:'finished'},{id:'2',shelfId:'b',tracked:true},{id:'3',shelfId:'a',tracked:true}];
test('rename keeps category identity, trims names and rejects reserved or duplicate names',()=>{
  const next=renameCategory(shelves,'a','  ML  ');
  assert.deepEqual(next,[shelves[0],{id:'a',name:'ML'},shelves[2]]);
  assert.equal(shelves[1].name,'AI');
  assert.equal(renameCategory(shelves,'a','AI'),shelves);
  for(const name of ['','  ','工作','未分类','x'.repeat(41)])assert.throws(()=>renameCategory(shelves,'a',name));
  assert.throws(()=>renameCategory(shelves,'reading','Other'));
  assert.throws(()=>renameCategory(shelves,'missing','Other'));
});
test('deleting a category atomically reassigns every record, preserving its metadata and id',()=>{
  const next=deleteCategory(shelves,books,'a');
  assert.deepEqual(next.shelves,[shelves[0],shelves[2]]);
  assert.deepEqual(next.books,[{...books[0],shelfId:'reading'},books[1],{...books[2],shelfId:'reading'}]);
  assert.equal(next.moved,2);
  assert.equal(books[0].shelfId,'a');
  assert.throws(()=>deleteCategory(shelves,books,'reading'));
  assert.throws(()=>deleteCategory(shelves,books,'missing'));
  assert.throws(()=>deleteCategory(shelves.slice(1),books,'a'));
  assert.deepEqual([...categoryCounts(books)],[['a',2],['b',1]]);
});
test('category filter keeps management action outside options and counts separate from labels',()=>{
  const doc=new JSDOM('<div id="picker"></div>').window.document;
  globalThis.document=doc;
  try {
    let managed=0,selected=0;
    const picker=createOptionPicker(doc.querySelector('#picker'),{
      options:[{id:'all',name:'全部类别',count:3},{id:'a',name:'AI',count:2}],
      onSelect:()=>selected++,
      footerAction:{label:'管理类别',onClick:()=>managed++}
    });
    const trigger=doc.querySelector('.category-trigger');
    trigger.click();
    const action=doc.querySelector('.category-footer-action');
    assert.ok(action);
    assert.equal(action.closest('[role="listbox"]'),null);
    assert.equal(doc.querySelectorAll('[role="option"]').length,2);
    assert.equal(doc.querySelector('.category-count').textContent,'3');
    action.click();
    assert.equal(managed,1);
    assert.equal(selected,0);
    assert.equal(picker.value,'all');
    assert.equal(trigger.getAttribute('aria-expanded'),'false');
    picker.destroy();
  }finally{delete globalThis.document;}
});
