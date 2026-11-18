/* Custom category dropdown, used on add-record forms.
 * The create-inline flow never leaves the popup nor changes the current file.
 */
export function createCategoryPicker(mount, { getCategories, createCategory, onSelect } = {}) {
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
  chevron.textContent = '⌄';
  trigger.append(label, chevron);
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
  input.placeholder = '新类别名称';
  input.setAttribute('aria-label', '新类别名称');
  input.required = true;
  const submit = document.createElement('button');
  submit.type = 'submit';
  submit.textContent = '新建';
  submit.className = 'category-create-submit';
  createForm.append(input, submit);
  panel.append(choices, createForm);
  root.append(trigger, panel);
  mount.replaceChildren(root);
  function update() {
    const selected = categories.find(c => c.id === value);
    if (!selected && categories.length) value = categories[0].id;
    label.textContent = categories.find(c => c.id === value)?.name || '选择类别';
    choices.replaceChildren();
    for (const category of categories) {
      const option = document.createElement('button');
      option.type = 'button';
      option.className = 'category-option' + (category.id === value ? ' is-selected' : '');
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', String(category.id === value));
      option.textContent = category.name;
      option.addEventListener('click', () => {
        value = category.id;
        setOpen(false);
        update();
        onSelect?.(value);
      });
      choices.append(option);
    }
  }
  function setOpen(next) {
    open = next;
    panel.hidden = !next;
    trigger.setAttribute('aria-expanded', String(next));
    if (next) input.value = '';
  }
  trigger.addEventListener('click', () => setOpen(!open));
  root.addEventListener('keydown', event => {
    if (event.key === 'Escape') { setOpen(false); trigger.focus(); }
  });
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
      input.setCustomValidity(error.message || '新建失败');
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
    destroy() { document.removeEventListener('click', onOutsideClick); root.remove(); }
  };
}
