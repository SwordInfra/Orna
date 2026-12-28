import { t, localizeStatic, categoryDisplayName, translateError } from './i18n.mjs';
import { categoryCounts, DEFAULT_CATEGORY_ID, validateCategoryName, assertCategoryUnique } from './category-management.mjs';

const CREATE = Symbol('create-category');
const icons = {
  folder: '<path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  pencil: '<path d="M15 5l4 4M4 20l4.5-1 12-12a2.8 2.8 0 0 0-4-4l-12 12L4 20z"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>'
};
function icon(doc, type) {
  const element = doc.createElement('span');
  element.className = 'category-manager-icon';
  element.setAttribute('aria-hidden', 'true');
  element.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">'+icons[type]+'</svg>';
  return element;
}
export function createCategoryManager(doc, { getData, onCreate, onRename, onDelete }) {
  const dialog = doc.createElement('dialog');
  dialog.className = 'category-manager';
  dialog.id = 'category-manager';
  dialog.setAttribute('aria-labelledby', 'category-manager-title');
  dialog.innerHTML = '<div class="category-manager-header"><div><h2 id="category-manager-title">管理类别</h2><p class="category-manager-summary"></p></div><button class="about-close" type="button" aria-label="关闭类别管理">×</button></div><div class="category-manager-list"></div><div class="category-manager-footer"></div><p class="category-manager-error" role="alert" hidden></p>';
  localizeStatic(dialog);
  doc.body.append(dialog);
  const list = dialog.querySelector('.category-manager-list');
  const footer = dialog.querySelector('.category-manager-footer');
  const summary = dialog.querySelector('.category-manager-summary');
  const error = dialog.querySelector('.category-manager-error');
  const close = dialog.querySelector('.about-close');
  let editing = null, deleting = null, busy = false, signature = '';
  let opener;
  function button(label, className, fn, iconType) {
    const node = doc.createElement('button');
    node.type = 'button';
    node.className = className;
    node.title = label;
    node.setAttribute('aria-label', label);
    if (iconType) node.append(icon(doc, iconType));
    else node.textContent = label;
    node.addEventListener('click', fn);
    return node;
  }
  function fail(message) {
    error.textContent = message;
    error.hidden = !message;
  }
  function reset() {
    editing = deleting = null;
    fail('');
    render(true);
  }
  async function commit(action) {
    if (busy) return;
    busy = true;
    dialog.setAttribute('aria-busy', 'true');
    for (const control of dialog.querySelectorAll('button,input')) control.disabled = true;
    fail('');
    try {
      await action();
      editing = deleting = null;
    } catch (err) {
      fail(translateError(err) || t('操作失败'));
    } finally {
      busy = false;
      dialog.removeAttribute('aria-busy');
      for (const control of dialog.querySelectorAll('button,input')) control.disabled = false;
      if (!editing && !deleting) render(true);
      else refresh();
    }
  }
  function editor(name, id, create = false) {
    const input = doc.createElement('input');
    input.type = 'text';
    input.className = 'category-name-editor';
    input.value = name;
    input.maxLength = 40;
    input.placeholder = create ? t('输入新类别名称') : t('类别名称');
    input.setAttribute('aria-label', create ? t('新类别名称') : t('修改类别名称'));
    input.addEventListener('input', () => fail(''));
    input.addEventListener('keydown', event => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (!busy) reset();
      } else if (event.key === 'Enter') {
        event.preventDefault();
        event.stopPropagation();
        if (busy) return;
        try {
          const next = validateCategoryName(input.value);
          assertCategoryUnique(getData().categories, next, create ? undefined : id);
          commit(() => create ? onCreate(next) : onRename(id, next));
        } catch (err) { fail(translateError(err)); }
      }
    });
    return input;
  }
  function beginEdit(id) {
    if (busy) return;
    editing = id; deleting = null; fail('');
    render(true);
    const input = dialog.querySelector('.category-name-editor');
    input?.focus();
    input?.select();
  }
  function render(force = false) {
    const {categories, records, counts=categoryCounts(records), total=records.length} = getData();
    const nextSignature = JSON.stringify(categories.map(c => [c.id,c.name,counts.get(c.id)||0]));
    summary.textContent = t('{0} 个类别 · {1} 条记录',categories.length,total);
    if (!force && (editing || deleting || busy)) {
      // A reading tick or another tab may update counts during an edit.
      // Keep the user's input and focus intact, but refresh live quantities.
      for (const row of list.querySelectorAll('[data-manage-category]')) {
        const count = counts.get(row.dataset.manageCategory) || 0;
        row.querySelector('.managed-category-count').textContent = t('{0} 条',count);
        const move = row.querySelector('.delete-category-detail');
        if (move) move.textContent = t('其中 {0} 条记录将移至「未分类」，阅读数据不会丢失。',count);
      }
      return;
    }
    if (!force && nextSignature === signature) return;
    signature = nextSignature;
    list.replaceChildren();
    for (const category of categories) {
      const row = doc.createElement('div');
      row.className = 'managed-category';
      row.dataset.manageCategory = category.id;
      const line = doc.createElement('div');
      line.className = 'managed-category-line';
      line.append(icon(doc, 'folder'));
      if (editing === category.id) {
        line.append(editor(category.name, category.id));
      } else {
        const name = doc.createElement('span');
        name.className = 'managed-category-name';
        name.textContent = categoryDisplayName(category);
        name.title = categoryDisplayName(category);
        line.append(name);
      }
      const count = doc.createElement('span');
      count.className = 'managed-category-count';
      count.textContent = t('{0} 条',counts.get(category.id)||0);
      line.append(count);
      const actions = doc.createElement('div');
      actions.className = 'managed-category-actions';
      if (category.id === DEFAULT_CATEGORY_ID) {
        const lock = icon(doc, 'lock'); lock.title = t('系统保留类别'); actions.append(lock);
      } else if (editing === category.id) {
        actions.append(button(t('取消编辑'), 'category-action-text', reset));
      } else {
        actions.append(button(t('重命名 {0}',categoryDisplayName(category)), 'category-icon-button', () => beginEdit(category.id), 'pencil'));
        actions.append(button(t('删除 {0}',categoryDisplayName(category)), 'category-icon-button delete-category-button', () => {
          editing = null; deleting = category.id; fail(''); render(true);
        }, 'trash'));
      }
      line.append(actions); row.append(line);
      if (deleting === category.id) {
        const confirm = doc.createElement('div');
        confirm.className = 'delete-category-confirm';
        const title = doc.createElement('strong'); title.textContent = t('删除「{0}」？',categoryDisplayName(category));
        const detail = doc.createElement('p');
        detail.className = 'delete-category-detail';
        detail.textContent = t('其中 {0} 条记录将移至「未分类」，阅读数据不会丢失。',counts.get(category.id)||0);
        const buttons = doc.createElement('div');
        buttons.className = 'category-confirm-actions';
        buttons.append(button(t('取消'),'outline small-button',reset),button(t('确认删除'),'category-danger-button',()=>commit(()=>onDelete(category.id))));
        confirm.append(title, detail, buttons); row.append(confirm);
      }
      list.append(row);
    }
    footer.replaceChildren();
    if (editing === CREATE) {
      footer.append(editor('',null,true),button(t('取消'),'category-action-text',reset));
    } else {
      const add = button(t('新建类别'),'category-manager-add',()=>beginEdit(CREATE),'plus');
      const label = doc.createElement('span'); label.textContent = t('新建类别'); add.append(label); footer.append(add);
    }
  }
  function refresh() { if (dialog.open) render(); }
  function open(trigger) {
    if (dialog.open) return;
    opener = trigger;
    editing = deleting = null;
    fail('');
    render(true);
    dialog.showModal();
  }
  close.addEventListener('click',()=>{ if (!busy) dialog.close(); });
  dialog.addEventListener('cancel',event=>{
    if (busy) event.preventDefault();
    else if (editing || deleting) { event.preventDefault(); reset(); }
  });
  dialog.addEventListener('close',()=>{ editing = deleting = null; opener?.focus({preventScroll:true}); });
  return {open, refresh, dialog};
}
