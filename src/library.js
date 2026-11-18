const state = { shelfId: 'all', query: '', shelves: [], books: [] };
const els = {
  nav: document.querySelector('#shelf-list'),
  books: document.querySelector('#books'),
  heading: document.querySelector('#heading'),
  summary: document.querySelector('#summary'),
  search: document.querySelector('#search'),
  form: document.querySelector('#create-shelf-form'),
  shelfName: document.querySelector('#new-shelf-name')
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
async function load() {
  const data = await chrome.storage.local.get(['books', 'shelves']);
  state.books = Array.isArray(data.books) ? data.books : [];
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
    (!query || `${b.title} ${b.url}`.toLocaleLowerCase().includes(query))
  ).sort((a, b) => b.lastOpenedAt - a.lastOpenedAt);
  els.summary.textContent = `${books.length} 本 · 累计约 ${duration(books.reduce((sum, b) => sum + (b.readSeconds || 0), 0))}`;
  els.books.replaceChildren();
  if (!books.length) {
    els.books.append(element('p', { class: 'empty-state' }, '暂无书籍。直接用浏览器打开 PDF，即可自动加入书架。'));
    return;
  }
  for (const book of books) {
    const card = element('article', { class: 'book-card' });
    card.append(element('div', { class: 'cover', 'aria-hidden': 'true' }, 'PDF'));
    const info = element('div', { class: 'book-info' });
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
      const { books: latest = [] } = await chrome.storage.local.get('books');
      await chrome.storage.local.set({ books: latest.map(b => b.id === book.id ? { ...b, shelfId: select.value } : b) });
      await load();
    });
    info.append(select);
    const actions = element('div', { class: 'book-actions' });
    const resume = element('button', { class: 'primary', type: 'button' }, '继续阅读');
    resume.addEventListener('click', () => chrome.tabs.create({ url: book.url }));
    const remove = element('button', { class: 'text-button', type: 'button' }, '移出书架');
    remove.addEventListener('click', async () => {
      if (!confirm(`移除「${book.title}」的阅读记录？不会删除原始 PDF 文件。`)) return;
      const { books: latest = [] } = await chrome.storage.local.get('books');
      await chrome.storage.local.set({ books: latest.filter(b => b.id !== book.id) });
      await load();
    });
    actions.append(resume, remove);
    info.append(actions);
    card.append(info);
    els.books.append(card);
  }
}
els.search.addEventListener('input', () => { state.query = els.search.value; render(); });
els.form.addEventListener('submit', async event => {
  event.preventDefault();
  const name = els.shelfName.value.trim();
  if (!name) return;
  const { shelves = [] } = await chrome.storage.local.get('shelves');
  if (shelves.some(s => s.name.toLocaleLowerCase() === name.toLocaleLowerCase())) {
    alert('书架名称已存在'); return;
  }
  await chrome.storage.local.set({ shelves: [...shelves, { id: crypto.randomUUID(), name }] });
  els.shelfName.value = '';
  await load();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.books || changes.shelves)) load().catch(console.error);
});
load().catch(console.error);
