import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { createCategoryPicker } from '../src/categories.mjs';

test('popup and full UI show exactly two top-level sections', async () => {
  for (const path of ['src/popup.html', 'src/library.html']) {
    const html = await readFile(path, 'utf-8');
    const dom = new JSDOM(html);
    const tabs = [...dom.window.document.querySelectorAll('.top-tabs .top-tab')].map(tab => tab.textContent.trim());
    assert.deepEqual(tabs, ['添加记录', '我的记录'], path);
    assert.equal(html.includes('最近浏览'), false, path);
    assert.equal(html.includes('在线 PDF 尚未加入书架'), false, path);
  }
});

test('category picker creates category inline and auto-selects it', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://extension.test/' });
  globalThis.document = dom.window.document;
  let created = 0;
  let selected = null;
  const picker = createCategoryPicker(document.querySelector('#root'), {
    getCategories: () => [{ id: 'reading', name: '未分类' }],
    createCategory: async name => {
      assert.equal(name, '技术资料');
      created++;
      return { category: { id: 'c2', name } };
    },
    onSelect: id => { selected = id; }
  });
  document.querySelector('.category-trigger').click();
  assert.equal(document.querySelector('.category-popover').hidden, false);
  const input = document.querySelector('.category-create input');
  input.value = '技术资料';
  const form = document.querySelector('.category-create');
  form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(created, 1);
  assert.equal(picker.value, 'c2');
  assert.equal(selected, 'c2');
  assert.equal(document.querySelector('.category-trigger').textContent.includes('技术资料'), true);
  assert.equal(document.querySelector('.category-popover').hidden, true);
  picker.destroy();
  delete globalThis.document;
});
