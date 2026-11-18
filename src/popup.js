const current = document.querySelector('#current');
document.querySelector('#open-library').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
  window.close();
});

(async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const { books = [] } = await chrome.storage.local.get('books');
  const book = books.find(b => b.url === canonical(tab?.url));
  current.replaceChildren();
  if (book) {
    const title = document.createElement('strong');
    title.textContent = book.title;
    const detail = document.createElement('p');
    detail.textContent = `最近阅读 ${new Date(book.lastOpenedAt).toLocaleString()} · 约 ${duration(book.readSeconds)}`;
    current.append(title, detail);
  } else {
    current.textContent = '当前不是已收录的 PDF。正常打开 PDF 后，它会自动加入书架。';
  }
  const fileAccess = await new Promise(resolve => chrome.extension.isAllowedFileSchemeAccess(resolve));
  document.querySelector('#file-hint').hidden = fileAccess;
})().catch(e => { current.textContent = `读取书架失败：${e.message}`; });

function canonical(raw) {
  try { const u = new URL(raw); u.hash = ''; return u.href; }
  catch { return raw; }
}
function duration(seconds = 0) {
  const mins = Math.floor(seconds / 60);
  return mins < 60 ? `${mins} 分钟` : `${Math.floor(mins / 60)} 小时 ${mins % 60} 分钟`;
}
