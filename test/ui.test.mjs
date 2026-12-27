import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { createCategoryPicker } from '../src/categories.mjs';

test('popup exposes enrollment while library exposes records and activity', async () => {
  for (const path of ['src/popup.html', 'src/library.html']) {
    const html = await readFile(path, 'utf-8');
    const dom = new JSDOM(html);
    const tabs = [...dom.window.document.querySelectorAll('.top-tabs .top-tab')].map(tab => tab.textContent.trim());
    assert.deepEqual(tabs, path.includes('popup')?['添加记录','我的记录']:['阅读足迹','我的记录'], path);
    assert.equal(html.includes('最近浏览'), false, path);
    assert.equal(html.includes('在线 PDF 尚未加入书架'), false, path);
  }
});

test('my records has no redundant add-record button or native source select', async () => {
  const html = await readFile('src/library.html', 'utf-8');
  const dom = new JSDOM(html);
  const page = dom.window.document;
  assert.equal(page.querySelector('#new-record'), null);
  assert.equal(page.querySelector('select#source-filter'), null);
  assert.ok(page.querySelector('#source-filter'));
  assert.equal(page.querySelector('[data-view="add"]'),null);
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


test('source selector uses same styled dropdown and updates source on click', async () => {
  const { createOptionPicker } = await import('../src/categories.mjs');
  const dom = new JSDOM('<div id="source"></div>', { url: 'https://extension.test/' });
  globalThis.document = dom.window.document;
  let latest = 'all';
  const picker = createOptionPicker(document.querySelector('#source'), {
    options: [
      { id: 'all', name: '全部来源' },
      { id: 'local', name: '本地' },
      { id: 'online', name: '在线' }
    ],
    onSelect(value) { latest = value; }
  });
  assert.equal(document.querySelector('.category-trigger')?.textContent.includes('全部来源'), true);
  document.querySelector('.category-trigger').click();
  [...document.querySelectorAll('.category-option')].find(el => el.textContent === '本地').click();
  assert.equal(latest, 'local');
  assert.equal(picker.value, 'local');
  assert.equal(document.querySelector('.category-popover').hidden, true);
  picker.destroy();
  delete globalThis.document;
});

test('category selector keeps a newly created category selected through refresh', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'https://extension.test/' });
  globalThis.document = dom.window.document;
  let categories = [{ id: 'reading', name: '未分类' }];
  let savedCategory;
  const picker = createCategoryPicker(document.querySelector('#root'), {
    getCategories: () => categories,
    createCategory: async name => {
      savedCategory = { id: 'created', name };
      // Simulate storage.onChanged causing a refresh during create.
      picker.refresh(categories);
      categories = [...categories, savedCategory];
      return { category: savedCategory };
    }
  });
  document.querySelector('.category-trigger').click();
  document.querySelector('.category-create input').value = '新资料';
  document.querySelector('.category-create').dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }));
  await new Promise(resolve => setTimeout(resolve, 0));
  picker.refresh(categories);
  assert.equal(picker.value, savedCategory.id);
  picker.destroy();
  delete globalThis.document;
});


test('cover renderer is declared as a separate MV3 offscreen extension document', async () => {
  const manifest = JSON.parse(await readFile('manifest.json', 'utf8'));
  assert.ok(manifest.permissions.includes('offscreen'));
  assert.ok(manifest.host_permissions.includes('file:///*'));
  const html = await readFile('src/offscreen.html', 'utf8');
  assert.ok(html.includes('offscreen.js'));
  assert.ok(!html.includes('pdf-viewer'), 'must not replace native PDF rendering');
});

test('Settings has no manual backup entrypoints and routes PDFs through a single reader', async () => {
  const html = await readFile('src/library.html', 'utf8');
  const js = await readFile('src/library.js', 'utf8');
  assert.doesNotMatch(html, /id="export-backup"/);
  assert.doesNotMatch(html, /id="import-backup"/);
  assert.doesNotMatch(html, /id="backup-file"/);
  assert.doesNotMatch(js, /export-backup/);
  assert.doesNotMatch(js, /import-backup/);
  assert.match(js, /command\('open-record',\{bookId:book.id\}\)/);
  const background=await readFile('src/library-controller.mjs','utf8');
  assert.doesNotMatch(background,/\.visualProgress|\.nativeProgress\b|browserKind\(/);
  assert.doesNotMatch(background,/preferOriginal|switchEnrolledPdf/);
  const manifest = JSON.parse(await readFile('manifest.json', 'utf8'));
  assert.equal(manifest.key, undefined, 'do not change the existing unpacked extension ID during this migration');
});


test('web bookmarks share record navigation and never require PDF cover rendering', async () => {
  const [popup, library, popupJs, libraryJs] = await Promise.all(
    ['src/popup.html', 'src/library.html', 'src/popup.js', 'src/library.js'].map(path => readFile(path, 'utf8'))
  );
  for (const html of [popup, library]) {
    const label=new JSDOM(html).window.document.querySelector('label[for="online-url"]');
    assert.equal(label?.textContent,html===popup?'网页或 PDF 链接':undefined);
    assert.doesNotMatch(html,/id="link-(?:is-pdf|kind)"/);
  }
  assert.ok(libraryJs.includes("name: t('网页')"));
  assert.ok(libraryJs.includes("renderWebFallback(book, preview)"));
  assert.ok(libraryJs.includes("else renderCover(book, preview)"));
  assert.ok(popupJs.includes("renderWebFallback(book, cover)"));
  assert.ok(libraryJs.includes("createRecordReadActions(document,book,preview"));
  assert.ok(popupJs.includes("target.url"));
  assert.ok(libraryJs.includes("command('open-record',{bookId:book.id})"));
  assert.ok(popupJs.includes("command('open-record',{bookId:book.id})"));
});

test('consistent Orna artwork across browser toolbar and extension pages', async () => {
  const manifest = JSON.parse(await readFile('manifest.json', 'utf8'));
  for (const size of [16, 32, 48, 128]) {
    const path = manifest.icons?.[size];
    assert.equal(path, 'src/assets/icon-' + size + '.png');
    const png = await readFile(path);
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
    assert.equal(png[25], 6, 'icon has an alpha channel for rounded corners');
    if (size <= 32) assert.equal(manifest.action.default_icon[size], path);
  }
  for (const file of ['src/popup.html', 'src/library.html']) {
    const dom = new JSDOM(await readFile(file, 'utf8'));
    const doc = dom.window.document;
    assert.equal(doc.querySelector('.brand-icon').getAttribute('src'), 'assets/icon-128.png');
    assert.equal(doc.querySelector('link[rel="icon"]').getAttribute('href'), 'assets/icon-32.png');
  }
  assert.equal(manifest.key, undefined, 'branding must not change the extension ID');
});


test('category filter and search are global; type filter is inside the selected category', async () => {
  const doc = new JSDOM(await readFile('src/library.html','utf8')).window.document;
  assert.ok(doc.querySelector('.reading-views + .toolbar .toolbar-search #category-filter'));
  assert.equal(doc.querySelector('.toolbar-search #source-filter'),null);
  assert.ok(doc.querySelector('#category-context[hidden] #source-filter'));
  assert.ok(doc.querySelector('.toolbar-search #search'));
  assert.equal(doc.querySelector('#category-filters'),null);
  const js = await readFile('src/library.js','utf8');
  assert.match(js,/createOptionPicker\(\$\('#category-filter'\)/);
  assert.doesNotMatch(js,/filter-chip/);
});

test('option picker can refresh dynamic categories and preserve a valid selection', async () => {
  const {createOptionPicker} = await import('../src/categories.mjs');
  const doc = new JSDOM('<div id="picker"></div>').window.document;
  globalThis.document = doc;
  try {
    let selected;
    const picker = createOptionPicker(doc.querySelector('#picker'),{
      options:[{id:'all',name:'全部类别'},{id:'ai',name:'AI'}],onSelect:id=>selected=id
    });
    doc.querySelector('.category-trigger').click();
    doc.querySelectorAll('.category-option')[1].click();
    assert.equal(selected,'ai');
    picker.refresh([{id:'all',name:'全部类别'},{id:'ai',name:'Artificial Intelligence'},{id:'new',name:'新类别'}]);
    assert.equal(picker.value,'ai');
    assert.match(doc.querySelector('.category-trigger').textContent,/Artificial Intelligence/);
    picker.refresh([{id:'all',name:'全部类别'}]);
    assert.equal(picker.value,'all');
    picker.destroy();
  } finally { delete globalThis.document; }
});

test('library starts with a gated activity home above the period and calendar controls',async()=>{
  const doc=new JSDOM(await readFile('src/library.html','utf8')).window.document;
  const root=doc.querySelector('#view-activity');
  assert.equal(doc.querySelector('.library-tabs .top-tab').dataset.view,'activity');
  assert.ok(doc.querySelector('[data-view=activity]').hidden);
  assert.ok(doc.querySelector('#view-records').hidden);
  assert.ok(root.hidden);
  assert.equal(root.querySelector('#activity-all').textContent.trim(),'查看全部');
  assert.deepEqual([...root.querySelectorAll('h2,h3')].map(h=>h.textContent),['最近阅读','分类书架','阅读概览','阅读日历','阅读时长趋势']);
  const shelves=root.querySelector('#activity-recent + #activity-shelves');
  assert.ok(shelves.hidden);
  assert.ok(shelves.nextElementSibling.classList.contains('activity-overview'));
  for(const id of ['activity-average','activity-theme','activity-sync','activity-settings','activity-about'])assert.ok(doc.getElementById(id),id);
});
