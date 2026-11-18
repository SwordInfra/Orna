import { normalizePdfUrl, classifyPdfUrl } from './core.mjs';

const current = document.querySelector('#current');
const panel = document.querySelector('#add-panel');
const addButton = document.querySelector('#add-current');
const shelfChoice = document.querySelector('#shelf-choice');
const status = document.querySelector('#status');
let activeTab = null;

document.querySelector('#open-library').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
  window.close();
});

function duration(seconds = 0) {
  const mins = Math.floor(seconds / 60);
  return mins < 60 ? `${mins} 分钟` : `${Math.floor(mins / 60)} 小时 ${mins % 60} 分钟`;
}

async function load() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTab = tab;
  const { books = [], shelves = [] } = await chrome.storage.local.get(['books', 'shelves']);
  const url = normalizePdfUrl(tab?.url);
  const knownUrl = normalizePdfUrl(tab?.url, { allowSuffixlessOnline: true });
  const book = books.find(b => b.tracked === true && b.url === knownUrl);
  const fileAccess = await new Promise(resolve => chrome.extension.isAllowedFileSchemeAccess(resolve));
  document.querySelector('#file-hint').hidden = fileAccess;

  current.replaceChildren();
  panel.hidden = true;
  if (book) {
    const title = document.createElement('strong');
    title.textContent = book.title;
    const detail = document.createElement('p');
    detail.textContent = `已加入书架 · ${book.type === 'local' ? '本地 PDF' : '在线 PDF'} · 累计约 ${duration(book.readSeconds)}`;
    current.append(title, detail);
  } else if (url && !(url.startsWith('file:') && !fileAccess)) {
    current.textContent = `${classifyPdfUrl(url) === 'local' ? '本地' : '在线'} PDF 尚未加入书架。添加后才会开始记录阅读历史。`;
    shelfChoice.replaceChildren();
    for (const shelf of shelves) {
      const option = document.createElement('option');
      option.value = shelf.id;
      option.textContent = shelf.name;
      shelfChoice.append(option);
    }
    panel.hidden = false;
  } else {
    current.textContent = '请先在浏览器中打开在线或本地 PDF，再点击这里将它添加到书架。';
    if (!fileAccess) current.textContent += ' 本地文件还需要开启文件网址访问权限。';
  }
}

addButton.addEventListener('click', async () => {
  addButton.disabled = true;
  status.textContent = '正在添加…';
  try {
    const result = await chrome.runtime.sendMessage({
      namespace: 'weblibrary',
      type: 'enroll-current',
      tabId: activeTab.id,
      shelfId: shelfChoice.value
    });
    if (!result?.ok) throw new Error(result?.error || '添加失败');
    status.textContent = result.added ? '已添加到书架，开始跟踪阅读记录。' : '这本 PDF 已在书架中。';
    await load();
  } catch (error) {
    status.textContent = error.message;
  } finally {
    addButton.disabled = false;
  }
});

load().catch(e => { current.textContent = `读取书架失败：${e.message}`; });
