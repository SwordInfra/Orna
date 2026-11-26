import { getReadingStatus, readingStatusCounts, READING_STATUSES, READING_LABELS } from './reading-status.mjs';

export function renderReadingViews(target, books, selected, onSelect) {
  const doc = target.ownerDocument;
  const counts = readingStatusCounts(books);
  target.replaceChildren();
  for (const id of ['all', ...READING_STATUSES]) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.dataset.readingView = id;
    button.className = 'reading-view' + (id === selected ? ' active' : '');
    button.setAttribute('aria-pressed', String(id === selected));
    button.textContent = READING_LABELS[id] + ' · ' + counts[id];
    button.addEventListener('click', () => onSelect(id));
    target.append(button);
  }
}
export function createReadingStatusLabel(doc, book) {
  const status = getReadingStatus(book);
  const node = doc.createElement('span');
  node.className = 'reading-state';
  node.dataset.state = status;
  node.textContent = READING_LABELS[status];
  return node;
}
export function createReadingStatusMenu(doc, book, {onStatus, onRemove, onError = console.error}) {
  const details = doc.createElement('details');
  details.className = 'reading-status-menu';
  const trigger = doc.createElement('summary');
  trigger.textContent = '⋯';
  trigger.setAttribute('aria-label', '操作：' + book.title);
  trigger.title = '更多操作';
  const panel = doc.createElement('div');
  panel.className = 'reading-menu-panel';
  function addAction(label, action, data) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.textContent = label;
    if (data) {
      button.dataset.readingStatus = data;
      if (book.readingStatus === data) button.classList.add('selected');
    }
    button.addEventListener('click', async () => {
      details.open = false;
      try { await action(); } catch (error) { onError(error); }
    });
    panel.append(button);
    return button;
  }
  for (const status of READING_STATUSES) {
    addAction('标记为' + READING_LABELS[status], () => onStatus(status), status);
  }
  if (onRemove) addAction('删除记录', onRemove).classList.add('danger');
  details.append(trigger, panel);
  details.addEventListener('keydown', event => {
    if (event.key === 'Escape') { details.open = false; trigger.focus(); }
  });
  details.addEventListener('toggle', () => {
    if (!details.open) return;
    // Fixed placement escapes the popup's scroll container; flip near its lower edge.
    const rect = trigger.getBoundingClientRect();
    const viewport = doc.defaultView;
    const height = panel.offsetHeight;
    const width = panel.offsetWidth;
    panel.style.left = Math.max(4, Math.min(rect.right - width, viewport.innerWidth - width - 4)) + 'px';
    panel.style.top = Math.max(4, rect.bottom + 5 + height <= viewport.innerHeight - 4
      ? rect.bottom + 5 : rect.top - height - 5) + 'px';
    for (const other of doc.querySelectorAll('.reading-status-menu[open]')) if (other !== details) other.open = false;
  });
  return details;
}
// One delegated outside-click handler per extension page, not one per record.
export function installReadingMenuDismiss(doc) {
  const closeAll = () => {
    for (const menu of doc.querySelectorAll('.reading-status-menu[open]')) menu.open = false;
  };
  doc.defaultView.addEventListener('resize', closeAll);
  doc.addEventListener('scroll', closeAll, true);
  doc.addEventListener('click', event => {
    for (const menu of doc.querySelectorAll('.reading-status-menu[open]')) {
      if (!menu.contains(event.target)) menu.open = false;
    }
  });
}
