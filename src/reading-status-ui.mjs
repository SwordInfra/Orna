import { t } from './i18n.mjs';
import {recordIcon} from './record-presentation.mjs';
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
    const separator=doc.createElement('span');
    separator.className='reading-view-separator';separator.textContent=' · ';
    const count=doc.createElement('span');
    count.className='reading-view-count';count.textContent=String(counts[id]);
    button.append(doc.createTextNode(t(READING_LABELS[id])),separator,count);
    button.setAttribute('aria-label',t(READING_LABELS[id])+' · '+counts[id]);
    button.addEventListener('click', () => onSelect(id));
    target.append(button);
  }
}
const statusLabel=status=>t({unread:'未阅读',reading:'阅读中',finished:'已读完'}[status]);
export function createReadingStatusLabel(doc, book) {
  const status = getReadingStatus(book);
  const node = doc.createElement('span');
  node.className = 'reading-state';
  node.dataset.state = status;
  node.textContent = statusLabel(status);
  return node;
}
export function createReadingStatusMenu(doc, book, {onStatus, onRemove, categoryMount, onDetails, onMoveCategory, onCopy, combined=false, vertical=false, onError = console.error}) {
  const details = doc.createElement('details');
  details.className = 'reading-status-menu';
  const trigger = doc.createElement('summary');
  if(onStatus&&!combined){
    details.classList.add('record-status-menu');
    trigger.append(createReadingStatusLabel(doc,book));
    const chevron=doc.createElement('span');
    chevron.className='status-chevron';
    chevron.setAttribute('aria-hidden','true');
    trigger.append(chevron);
    trigger.setAttribute('aria-label',t('阅读状态')+' · '+book.title+' · '+statusLabel(getReadingStatus(book)));
  }else{
    details.classList.add('record-more-menu');
    if(combined){
      const ns='http://www.w3.org/2000/svg';
      const icon=doc.createElementNS(ns,'svg');
      icon.setAttribute('class','card-more-icon');
      icon.setAttribute('viewBox','0 0 16 16');
      icon.setAttribute('aria-hidden','true');
      icon.setAttribute('focusable','false');
      for(const x of [3,8,13]){
        const dot=doc.createElementNS(ns,'circle');
        dot.setAttribute('cx',vertical?'8':String(x));
        dot.setAttribute('cy',vertical?String(x):'8');
        dot.setAttribute('r','1.3');
        icon.append(dot);
      }
      trigger.append(icon);
    }else trigger.textContent='⋯';
    trigger.setAttribute('aria-label',t('操作：{0}',book.title));
    trigger.title=t('更多操作');
  }
  const panel = doc.createElement('div');
  panel.className = 'reading-menu-panel';
  if(combined){
    panel.classList.add('card-action-panel');
  }else{
    const header=doc.createElement('div');
    header.className='reading-menu-header';
    if(onStatus){const current=createReadingStatusLabel(doc,book);current.className='menu-current-status';header.append(current);}
    else header.textContent='⋯';
    panel.append(header);
  }
  function divider(){
    if(!combined||!panel.childElementCount)return;
    const line=doc.createElement('div');
    line.className='card-menu-divider';
    line.setAttribute('role','separator');
    panel.append(line);
  }
  function addAction(label, action, data, icon, target=panel) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className='menu-action';
    if(icon)button.append(recordIcon(doc,icon,'menu-action-icon'));
    else if(data==='unread'){
      const dot=doc.createElement('span');dot.className='menu-action-icon menu-unread-dot';button.append(dot);
    }
    const caption=doc.createElement('span');caption.className='menu-action-label';caption.textContent=label;button.append(caption);
    if (data) {
      button.dataset.readingStatus = data;
      if (getReadingStatus(book) === data) {button.classList.add('selected');button.append(recordIcon(doc,'check','menu-check'));button.setAttribute('aria-current','true');}
    }
    button.addEventListener('click', async () => {
      details.open = false;
      try { await action(); } catch (error) { onError(error); }
    });
    target.append(button);
    return button;
  }
  if(onMoveCategory)addAction(t('移动到类别'),onMoveCategory,undefined,'folder').dataset.moveCategory='true';
  if(onDetails)addAction(t('详细信息'),onDetails,undefined,'info').dataset.menuAction='details';
  if(onCopy)addAction(t('复制完整地址'),onCopy,undefined,'copy').dataset.menuAction='copy';
  if(onStatus){
    let group=panel;
    if(combined){
      divider();
      group=doc.createElement('div');
      group.className='card-menu-status-group';
      group.setAttribute('role','group');
      group.setAttribute('aria-label',t('阅读状态'));
      const label=doc.createElement('div');
      label.className='card-menu-section-title';
      label.textContent=t('阅读状态');
      label.setAttribute('aria-hidden','true');
      group.append(label);
      panel.append(group);
    }
    for(const status of READING_STATUSES){
      addAction(statusLabel(status),()=>onStatus(status),status,{reading:'book',finished:'finished'}[status],group);
    }
  }
  if(categoryMount){
    divider();
    const move=doc.createElement('button');
    move.type='button';move.className='menu-action move-category-action';move.dataset.moveCategory='true';
    move.setAttribute('aria-expanded','false');
    const caption=doc.createElement('span');caption.className='menu-action-label';caption.textContent=t('移动到类别');
    move.append(recordIcon(doc,'folder','menu-action-icon'),caption);
    if(combined)move.append(recordIcon(doc,'chevronRight','card-menu-chevron'));
    categoryMount.hidden=true;
    move.addEventListener('click',event=>{
      event.stopPropagation();
      categoryMount.hidden=!categoryMount.hidden;
      move.setAttribute('aria-expanded',String(!categoryMount.hidden));
      const categoryTrigger=categoryMount.querySelector('.category-trigger');
      if(!categoryMount.hidden && categoryTrigger?.getAttribute('aria-expanded')==='false')categoryTrigger.click();
      positionReadingMenu(details);
    });
    panel.append(move,categoryMount);
    categoryMount.addEventListener('click',()=>positionReadingMenu(details));
    details.addEventListener('toggle',()=>{
      if(!details.open){categoryMount.hidden=true;move.setAttribute('aria-expanded','false');}
    });
  }
  if(onRemove){divider();addAction(t('删除记录'),onRemove,undefined,'trash').classList.add('danger');}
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
  const body = details.ownerDocument.body;
  const popup = body.classList.contains('popup');
  const bottom = popup && body.clientHeight ? Math.min(body.clientHeight,viewport.innerHeight) : viewport.innerHeight;
  const gap = popup ? 6 : 5;
  if (popup) {
    // Leave the trigger visible and let only the category options scroll
    // when a short toolbar popup cannot fit the full menu above or below.
    const room = Math.max(rect.top, bottom - rect.bottom);
    panel.style.maxHeight = Math.max(0, Math.min(275, room - 16)) + 'px';
  }
  const height = panel.offsetHeight;
  const width = panel.offsetWidth;
  panel.style.left = Math.max(4, Math.min(rect.right - width, viewport.innerWidth - width - 4)) + 'px';
  panel.style.top = Math.max(4, Math.min(bottom - height - 4,
    rect.bottom + gap + height <= bottom - 4 ? rect.bottom + gap : rect.top - height - gap)) + 'px';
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
    if (doc.querySelector('.reading-status-menu[open], .inline-title-editor[data-editing="true"], [data-record-category] .category-trigger[aria-expanded="true"]')) { pending = true; return; }
    pending = false;
    render();
  };
  doc.addEventListener('toggle', event => {
    if (pending && event.target.matches?.('.reading-status-menu') && !event.target.open) flush();
  }, true);
  doc.addEventListener('record-category-toggle',()=>{if(pending)setTimeout(()=>{if(pending)flush();},0);});
  doc.addEventListener('title-edit-end',event=>{
    if(!pending)return;
    if(event.detail?.blur) setTimeout(()=>{if(pending)flush();},0);
    else flush();
  });
  return flush;
}
