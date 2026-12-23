import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
import {createOptionPicker,createCategoryPicker} from '../src/categories.mjs';
const read=file=>readFileSync(new URL('../src/'+file,import.meta.url),'utf8');

test('Reader and record details both ship the shared select skin and preserve native options',()=>{
  const reader=new JSDOM(read('reader/reader.html')).window.document;
  const library=new JSDOM(read('library.html')).window.document;
  const target=reader.getElementById('translation-target');
  assert.ok(target.matches('select.orna-select'));
  assert.deepEqual(Array.from(target.options,o=>o.value),['zh-CN','zh-TW','en','ja']);
  assert.ok(reader.querySelector('link[rel=stylesheet][href="../branded-select.css"]'));
  assert.ok(library.querySelector('link[rel=stylesheet][href="branded-select.css"]'));
  assert.match(read('library.js'),/categories\.className\s*=\s*'orna-select'/);
  const css=read('branded-select.css');
  assert.match(css,/::picker\(select\)/);
  assert.match(css,/::checkmark/);
  assert.match(css,/appearance:\s*none/);
  assert.match(css,/appearance:\s*base-select/);
});

for(const kind of ['category','option'])test(kind+' menus expose keyboard focus without putting glyphs in accessible labels',()=>{
  const {window}=new JSDOM('<div id="picker"></div>');
  const root=window.document.getElementById('picker');
  const options=[{id:'a',name:'Alpha'},{id:'b',name:'Beta'},{id:'c',name:'Gamma'}];
  const picked=[];
  const onSelect=id=>picked.push(id);
  const picker=kind==='option'?createOptionPicker(root,{options,onSelect}):
    createCategoryPicker(root,{getCategories:()=>options,onSelect});
  picker.select('b');
  const trigger=root.querySelector('.category-trigger');
  assert.equal(trigger.textContent,'Beta');
  assert.equal(root.querySelector('.category-chevron').getAttribute('aria-hidden'),'true');
  const press=key=>window.document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
  trigger.focus();press('ArrowDown');
  assert.equal(trigger.getAttribute('aria-expanded'),'true');
  assert.equal(window.document.activeElement.getAttribute('aria-selected'),'true');
  press('End');assert.equal(window.document.activeElement.textContent,'Gamma');
  press('Home');assert.equal(window.document.activeElement.textContent,'Alpha');
  press('Escape');assert.equal(window.document.activeElement,trigger);
  assert.equal(trigger.getAttribute('aria-expanded'),'false');
  assert.deepEqual(picked,[]);
  press('ArrowUp');press('ArrowDown');window.document.activeElement.click();
  assert.deepEqual(picked,['c']);
  assert.equal(trigger.getAttribute('aria-expanded'),'false');
  assert.equal(window.document.activeElement,trigger);
  picker.destroy();window.close();
});
