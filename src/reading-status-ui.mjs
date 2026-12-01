import { t } from './i18n.mjs';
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
    button.textContent = t(READING_LABELS[id]) + ' · ' + counts[id];
    button.addEventListener('click', () => onSelect(id));
    target.append(button);
  }
}
export function createReadingStatusLabel(doc, book) {
  const status = getReadingStatus(book);
  const node = doc.createElement('span');
  node.className = 'reading-state';
  node.dataset.state = status;
  node.textContent = t(READING_LABELS[status]);
  return node;
}
export function createReadingStatusMenu(doc, book, {onStatus, onRemove, onRelink, categoryMount, onError = console.error}) {
  const details = doc.createElement('details');
  details.className = 'reading-status-menu';
  const trigger = doc.createElement('summary');
  if(onStatus){
    details.classList.add('record-status-menu');
    trigger.append(createReadingStatusLabel(doc,book));
    const chevron=doc.createElement('span');
    chevron.className='status-chevron';
    chevron.textContent='⌄';
    chevron.setAttribute('aria-hidden','true');
    trigger.append(chevron);
    trigger.setAttribute('aria-label',t('阅读状态')+' · '+book.title+' · '+t(READING_LABELS[getReadingStatus(book)]));
  }else{
    details.classList.add('record-more-menu');
    trigger.textContent='⋯';
    trigger.setAttribute('aria-label',t('操作：{0}',book.title));
    trigger.title=t('更多操作');
  }
  const panel = doc.createElement('div');
  panel.className = 'reading-menu-panel';
  function addAction(label, action, data) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.textContent = label;
    if (data) {
      button.dataset.readingStatus = data;
      if (getReadingStatus(book) === data) button.classList.add('selected');
    }
    button.addEventListener('click', async () => {
      details.open = false;
      try { await action(); } catch (error) { onError(error); }
    });
    panel.append(button);
    return button;
  }
  if(onStatus)for (const status of READING_STATUSES) {
    addAction(t(READING_LABELS[status]), () => onStatus(status), status);
  }
  if(categoryMount){
    const label=doc.createElement('span');
    label.className='move-category-label';
    label.textContent=t('移动到类别');
    panel.append(label,categoryMount);
    categoryMount.addEventListener('click',()=>positionReadingMenu(details));
  }
  if(onRelink)addAction(t('重新关联 PDF'),onRelink).dataset.relinkPdf='true';
  if (onRemove) addAction(t('删除记录'), onRemove).classList.add('danger');
  details.append(trigger, panel);
  details.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.defaultPrevented) { details.open = false; trigger.focus(); }
  });
  details.addEventListener('toggle', () => {
    if (!details.open) return;
    positionReadingMenu(details);
    for (const other of doc.querySelectorAll('.reading-status-menu[open]')) if (other !== details) other.open = false;
  });
  return details;
}
export function positionReadingMenu(details) {
  if (!details.open || !details.isConnected) return;
  const trigger = details.querySelector('summary');
  const panel = details.querySelector('.reading-menu-panel');
  const viewport = details.ownerDocument.defaultView;
  const rect = trigger.getBoundingClientRect();
  const clip = trigger.closest('.records-scroll')?.getBoundingClientRect();
  if (clip && (rect.bottom <= clip.top || rect.top >= clip.bottom)) { details.open = false; return; }
  const height = panel.offsetHeight;
  const width = panel.offsetWidth;
  panel.style.left = Math.max(4, Math.min(rect.right - width, viewport.innerWidth - width - 4)) + 'px';
  panel.style.top = Math.max(4, Math.min(viewport.innerHeight - height - 4,
    rect.bottom + 5 + height <= viewport.innerHeight - 4 ? rect.bottom + 5 : rect.top - height - 5)) + 'px';
}
// Scroll events may arrive after the trigger is clicked (including automatic
// scrolling to a record). Reposition rather than closing the user's menu.
export function installReadingMenuDismiss(doc) {
  const reposition = () => {
    for (const menu of doc.querySelectorAll('.reading-status-menu[open]')) positionReadingMenu(menu);
  };
  doc.defaultView.addEventListener('resize', reposition);
  doc.addEventListener('scroll', reposition, true);
  doc.addEventListener('click', event => {
    for (const menu of doc.querySelectorAll('.reading-status-menu[open]')) {
      if (!menu.contains(event.target)) menu.open = false;
    }
  });
}
// Storage changes can rebuild every record while a user is choosing an action.
// Coalesce redraws while a menu is open and apply the latest data on dismissal.
export function createMenuSafeRender(doc, render) {
  let pending = false;
  const flush = () => {
    if (doc.querySelector('.reading-status-menu[open], .inline-title-editor[data-editing="true"]')) { pending = true; return; }
    pending = false;
    render();
  };
  doc.addEventListener('toggle', event => {
    if (pending && event.target.matches?.('.reading-status-menu') && !event.target.open) flush();
  }, true);
  doc.addEventListener('title-edit-end',event=>{
    if(!pending)return;
    if(event.detail?.blur) setTimeout(()=>{if(pending)flush();},0);
    else flush();
  });
  return flush;
}
