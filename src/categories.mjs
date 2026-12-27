import { t, categoryDisplayName, translateError } from './i18n.mjs';
// Full-page pickers are viewport-positioned so they can extend past the
// independent record scroller without being clipped at its edges.
function installLibraryPopover(root, trigger, panel, close) {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  const modal = root.closest('.about-dialog');
  if (!modal && !doc.body.classList.contains('library')) return {position(){}, destroy(){}};
  function position(event) {
    if (panel.hidden || !root.isConnected || (event?.target instanceof win.Node && panel.contains(event.target))) return;
    const rect = trigger.getBoundingClientRect();
    const scroll = (modal || trigger.closest('.records-scroll'))?.getBoundingClientRect();
    const top = Math.max(0, scroll?.top || 0);
    const bottom = Math.min(win.innerHeight, scroll?.bottom || win.innerHeight);
    if (rect.bottom <= top || rect.top >= bottom || !rect.width) { close(); return; }
    const rightAligned = modal || root.closest('#source-filter');
    const preferred = modal ? 160 : rightAligned ? 156 : panel.classList.contains('has-footer') ? 220 : 210;
    const left = modal ? Math.max(4, scroll.left + 8) : 4;
    const right = modal ? Math.min(win.innerWidth - 4, scroll.right - 8) : win.innerWidth - 4;
    const width = Math.min(310, right - left, Math.max(rect.width, preferred));
    panel.style.width = width + 'px';
    panel.style.right = 'auto';
    panel.style.left = Math.max(left, Math.min(rightAligned ? rect.right-width : rect.left, right-width)) + 'px';
    panel.style.maxHeight = Math.max(0,win.innerHeight-8) + 'px';
    const naturalHeight = panel.offsetHeight;
    const below = (modal ? bottom : win.innerHeight) - rect.bottom - 10;
    const above = rect.top - (modal ? top : 0) - 10;
    const openBelow = naturalHeight <= below || below >= above;
    panel.style.maxHeight = Math.max(0, openBelow ? below : above) + 'px';
    panel.style.top = (openBelow ? rect.bottom+6 : Math.max(modal ? top+4 : 4,rect.top-6-panel.offsetHeight)) + 'px';
  }
  doc.addEventListener('scroll',position,true);
  win.addEventListener('resize',position);
  return {position, destroy(){doc.removeEventListener('scroll',position,true);win.removeEventListener('resize',position);}};
}
// Both the editable category picker and fixed option lists use real buttons.
// Keep arrow navigation inside the list, leaving the create form and footer
// in the normal tab order.
function installPickerKeys(root,trigger,panel,setOpen){
  root.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&!panel.hidden){
      event.preventDefault();event.stopPropagation();setOpen(false);trigger.focus();return;
    }
    if(event.target!==trigger&&!event.target.matches('[role="option"]'))return;
    if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
    event.preventDefault();
    if(panel.hidden)setOpen(true);
    const choices=Array.from(panel.querySelectorAll('[role="option"]'));
    if(!choices.length)return;
    const index=choices.indexOf(event.target);
    let next;
    if(event.key==='Home')next=choices[0];
    else if(event.key==='End')next=choices.at(-1);
    else if(index<0)next=choices.find(item=>item.getAttribute('aria-selected')==='true')??choices[0];
    else next=choices[(index+choices.length+(event.key==='ArrowDown'?1:-1))%choices.length];
    next.focus();
  });
}

/* Custom category dropdown, used on add-record forms.
 * The create-inline flow never leaves the popup nor changes the current file.
 */
export function createCategoryPicker(mount, { getCategories, createCategory, onSelect, inline = false, recordIcon } = {}) {
  const document=mount.ownerDocument;
  let value = 'reading';
  let open = false;
  let categories = [];
  const root = document.createElement('div');
  root.className = 'category-picker';
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'category-trigger';
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  const label = document.createElement('span');
  const chevron = document.createElement('span');
  chevron.className = 'category-chevron';
  chevron.setAttribute('aria-hidden', 'true');
  trigger.append(label, chevron);
  if(recordIcon){trigger.prepend(recordIcon);chevron.hidden=true;root.dataset.recordCategory='true';}
  const panel = document.createElement('div');
  panel.className = 'category-popover';
  panel.hidden = true;
  const choices = document.createElement('div');
  choices.className = 'category-options';
  choices.setAttribute('role', 'listbox');
  const createForm = document.createElement('form');
  createForm.className = 'category-create';
  const input = document.createElement('input');
  input.type = 'text';
  input.maxLength = 40;
  input.placeholder = t('新类别名称');
  input.setAttribute('aria-label', t('新类别名称'));
  input.required = true;
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.textContent = t('新建');
  submit.className = 'category-create-submit';
  createForm.append(input, submit);
  panel.append(choices, createForm);
  root.append(trigger, panel);
  mount.replaceChildren(root);
  const placement = inline ? {position(){},destroy(){}} : installLibraryPopover(root, trigger, panel, () => setOpen(false));
  function update() {
    const selected = categories.find(c => c.id === value);
    if (!selected && categories.length) value = categories[0].id;
    label.textContent = categoryDisplayName(categories.find(c => c.id === value)) || t('选择类别');
    if(recordIcon){trigger.title=label.textContent;trigger.setAttribute('aria-label',t('移动到类别')+' · '+label.textContent);trigger.classList.toggle('uncategorized',value==='reading');}
    choices.replaceChildren();
    for (const category of categories) {
      const option = document.createElement('button');
      option.type = 'button';
      option.className = 'category-option' + (category.id === value ? ' is-selected' : '');
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', String(category.id === value));
      option.textContent = categoryDisplayName(category);
      option.addEventListener('click', () => {
        value = category.id;
        setOpen(false);
        update();
        trigger.focus({preventScroll:true});
        onSelect?.(value);
      });
      choices.append(option);
    }
    placement.position();
  }
  function setOpen(next) {
    const changed=open!==next;
    open = next;
    panel.hidden = !next;
    trigger.setAttribute('aria-expanded', String(next));
    if (next) { input.value = ''; placement.position(); }
    if(changed&&recordIcon)root.dispatchEvent(new root.ownerDocument.defaultView.CustomEvent('record-category-toggle',{bubbles:true}));
  }
  trigger.addEventListener('click', () => setOpen(!open));
  installPickerKeys(root,trigger,panel,setOpen);
  const onOutsideClick = event => {
    if (root.isConnected && !root.contains(event.target)) setOpen(false);
  };
  document.addEventListener('click', onOutsideClick);
  createForm.addEventListener('submit', async event => {
    event.preventDefault();
    submit.disabled = true;
    try {
      const name = input.value.trim();
      if (!name) return;
      const result = await createCategory(name);
      if (!categories.some(cat => cat.id === result.category.id)) categories = [...categories, result.category];
      value = result.category.id;
      input.value = '';
      update();
      setOpen(false);
      onSelect?.(value);
    } catch (error) {
      input.setCustomValidity(translateError(error) || t('新建失败'));
      input.reportValidity();
      input.setCustomValidity('');
    } finally { submit.disabled = false; }
  });
  function refresh(next = getCategories?.() || []) {
    categories = next;
    update();
  }
  refresh();
  return {
    get value() { return value; },
    select(id) { value = id; update(); },
    refresh,
    destroy() { placement.destroy(); document.removeEventListener('click', onOutsideClick); root.remove(); }
  };
}

/** Shared visual language for non-editable filters, such as PDF source. */
export function createOptionPicker(mount, { options = [], initialValue, onSelect, footerAction, displayName, optionIcon } = {}) {
  const document = mount.ownerDocument;
  let value = initialValue ?? options[0]?.id;
  const root = document.createElement('div');
  root.className = 'category-picker option-picker';
  const trigger = document.createElement('button');
  trigger.className = 'category-trigger';
  trigger.type = 'button';
  trigger.setAttribute('aria-haspopup', 'listbox');
  trigger.setAttribute('aria-expanded', 'false');
  const label = document.createElement('span');
  const chevron = document.createElement('span');
  chevron.className = 'category-chevron';
  chevron.setAttribute('aria-hidden', 'true');
  trigger.append(label, chevron);
  const panel = document.createElement('div');
  panel.className = 'category-popover';
  const choices = footerAction ? document.createElement('div') : panel;
  choices.setAttribute('role', 'listbox');
  if (footerAction) {
    panel.classList.add('has-footer');
    choices.className = 'category-options';
    const action = document.createElement('button');
    action.type = 'button';
    action.className = 'category-footer-action';
    action.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2.5"/><circle cx="15" cy="17" r="2.5"/></svg>';
    const caption = document.createElement('span');
    caption.textContent = footerAction.label;
    action.append(caption);
    action.addEventListener('click', () => {
      setOpen(false);
      footerAction.onClick();
    });
    panel.append(choices, action);
  }
  panel.hidden = true;
  root.append(trigger, panel);
  mount.replaceChildren(root);
  const placement = installLibraryPopover(root, trigger, panel, () => setOpen(false));
  function setOpen(open) {
    panel.hidden = !open;
    trigger.setAttribute('aria-expanded', String(open));
    if (open) placement.position();
  }
  function render() {
    if (!options.some(o => o.id === value)) value = options[0]?.id;
    const selected = options.find(o => o.id === value);
    label.textContent = (displayName ? displayName(selected) : selected?.name) ?? t('选择');
    choices.replaceChildren();
    for (const option of options) {
      const item = document.createElement('button');
      item.className = 'category-option' + (option.id === value ? ' is-selected' : '');
      item.type = 'button';
      item.dataset.optionId = option.id;
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', String(option.id === value));
      const name = document.createElement('span');
      name.className = 'category-option-name';
      name.textContent = option.name;
      if (optionIcon) item.append(optionIcon.cloneNode(true));
      item.append(name);
      if (Number.isInteger(option.count)) {
        item.classList.add('with-count');
        const count = document.createElement('span');
        count.className = 'category-count';
        count.textContent = option.count;
        item.append(count);
        item.setAttribute('aria-label', t('{0}，{1} 条记录',option.name,option.count));
      }
      item.addEventListener('click', () => {
        value = option.id;
        setOpen(false);
        render();
        trigger.focus({preventScroll:true});
        onSelect?.(value);
      });
      choices.append(item);
    }
    placement.position();
  }
  trigger.addEventListener('click', () => setOpen(panel.hidden));
  installPickerKeys(root,trigger,panel,setOpen);
  const outside = event => {
    if (root.isConnected && !root.contains(event.target)) setOpen(false);
  };
  document.addEventListener('click', outside);
  render();
  return {
    get value() { return value; },
    select(next) { value = next; render(); },
    close() { setOpen(false); },
    setDisabled(disabled) { trigger.disabled = disabled; if (disabled) setOpen(false); },
    refresh(next) {
      if (JSON.stringify(next) === JSON.stringify(options)) return;
      options = next;
      render();
    },
    destroy() { placement.destroy(); document.removeEventListener('click', outside); root.remove(); }
  };
}
