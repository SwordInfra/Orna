const state = { shelfId: 'all', source: 'all', query: '', shelves: [], books: [] };
const els = {
  nav: document.querySelector('#shelf-list'),
  books: document.querySelector('#books'),
  heading: document.querySelector('#heading'),
  summary: document.querySelector('#summary'),
  search: document.querySelector('#search'),
  source: document.querySelector('#source-filter'),
  form: document.querySelector('#create-shelf-form'),
  shelfName: document.querySelector('#new-shelf-name'),
  onlineForm: document.querySelector('#online-form'),
  onlineUrl: document.querySelector('#online-url'),
  status: document.querySelector('#status')
};
function element(tag, attrs = {}, value = '') {
  const node = document.createElement(tag);
  for (const [key, val] of Object.entries(attrs)) node.setAttribute(key, val);
  if (value) node.textContent = value;
  return node;
}
function duration(seconds = 0) {
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes} 分钟` : `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`;
}
async function command(type, payload = {}) {
  const response = await chrome.runtime.sendMessage({ namespace: 'weblibrary', type, ...payload });
  if (!response?.ok) throw new Error(response?.error || '操作失败');
  return response;
}
async function load() {
  const data = await chrome.storage.local.get(['books', 'shelves']);
  state.books = Array.isArray(data.books) ? data.books.filter(b => b.tracked === true) : [];
  state.shelves = Array.isArray(data.shelves) ? data.shelves : [];
  render();
}
function render() {
  const shelves = [{ id: 'all', name: '全部书籍' }, ...state.shelves];
  els.nav.replaceChildren();
  for (const shelf of shelves) {
    const button = element('button', { type: 'button', class: `shelf-item ${state.shelfId === shelf.id ? 'selected' : ''}` }, shelf.name);
    button.addEventListener('click', () => { state.shelfId = shelf.id; render(); });
    els.nav.append(button);
  }
  els.heading.textContent = shelves.find(s => s.id === state.shelfId)?.name || '全部书籍';
  const query = state.query.trim().toLocaleLowerCase();
  const books = state.books.filter(b =>
    (state.shelfId === 'all' || b.shelfId === state.shelfId) &&
    (state.source === 'all' || b.type === state.source) &&
    (!query || `${b.title} ${b.url}`.toLocaleLowerCase().includes(query))
  ).sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
  const local = state.books.filter(b => b.type === 'local').length;
  const online = state.books.filter(b => b.type === 'online').length;
  els.summary.textContent = `${books.length} 本 · ${local} 本地 / ${online} 在线 · 阅读约 ${duration(books.reduce((sum, b) => sum + (b.readSeconds || 0), 0))}`;
  els.books.replaceChildren();
  if (!books.length) {
    els.books.append(element('p', { class: 'empty-state' }, '暂无匹配书籍。先打开 PDF，点击扩展图标并主动添加到书架。'));
    return;
  }
  for (const book of books) {
    const card = element('article', { class: 'book-card' });
    card.append(element('div', { class: 'cover', 'aria-hidden': 'true' }, 'PDF'));
    const info = element('div', { class: 'book-info' });
    info.append(element('span', { class: 'source-chip' }, book.type === 'local' ? '本地 PDF' : '在线 PDF'));
    info.append(element('h3', { title: book.title }, book.title));
    info.append(element('p', { class: 'muted' }, `最近阅读 ${new Date(book.lastOpenedAt).toLocaleString()}`));
    info.append(element('p', { class: 'muted' }, `约 ${duration(book.readSeconds)} · 打开 ${book.openCount || 0} 次`));
    const select = element('select', { 'aria-label': `设置 ${book.title} 所属书架` });
    for (const shelf of state.shelves) {
      const option = element('option', { value: shelf.id }, shelf.name);
      option.selected = shelf.id === book.shelfId;
      select.append(option);
    }
    select.addEventListener('change', async () => {
      try { await command('move-book', { bookId: book.id, shelfId: select.value }); }
      catch (error) { els.status.textContent = error.message; await load(); }
    });
    info.append(select);
    const actions = element('div', { class: 'book-actions' });
    const resume = element('button', { class: 'primary', type: 'button' }, '继续阅读');
    resume.addEventListener('click', async () => {
      try { await chrome.tabs.create({ url: book.url }); }
      catch (error) { els.status.textContent = `无法打开文件：${error.message}`; }
    });
    const remove = element('button', { class: 'text-button', type: 'button' }, '移出书架');
    remove.addEventListener('click', async () => {
      if (!confirm(`移除「${book.title}」的阅读记录？不会删除原始 PDF 文件。`)) return;
      try { await command('remove-book', { bookId: book.id }); await load(); }
      catch (error) { els.status.textContent = error.message; }
    });
    actions.append(resume, remove);
    info.append(actions);
    card.append(info);
    els.books.append(card);
  }
}
els.search.addEventListener('input', () => { state.query = els.search.value; render(); });
els.source.addEventListener('change', () => { state.source = els.source.value; render(); });
els.form.addEventListener('submit', async event => {
  event.preventDefault();
  const name = els.shelfName.value.trim();
  if (!name) return;
  try { await command('create-shelf', { name }); els.shelfName.value = ''; await load(); }
  catch (error) { els.status.textContent = error.message; }
});
els.onlineForm.addEventListener('submit', async event => {
  event.preventDefault();
  els.status.textContent = '正在添加…';
  try {
    const result = await command('enroll-online', { url: els.onlineUrl.value, shelfId: state.shelfId === 'all' ? undefined : state.shelfId });
    els.status.textContent = result.added ? '在线 PDF 已加入书架。' : '这本 PDF 已在书架中。';
    els.onlineUrl.value = '';
    await load();
  } catch (error) { els.status.textContent = error.message; }
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.books || changes.shelves)) load().catch(console.error);
});
load().catch(console.error);
