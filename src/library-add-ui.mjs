import { t, categoryDisplayName } from './i18n.mjs';
import { positionReadingMenu } from './reading-status-ui.mjs';

// Same anchored, scroll-aware menu primitive as the record actions.
// No category is selected or written before the user clicks an option.
export function createAddCategoryMenu(doc,{getCategories,onAdd,onError=console.error,canOpen=()=>true}) {
  const root=doc.createElement('details');
  root.className='reading-status-menu add-category-menu';
  const trigger=doc.createElement('summary');
  trigger.textContent=t('＋ 添加');
  trigger.setAttribute('aria-label',t('添加到类别'));
  const panel=doc.createElement('div');
  panel.className='reading-menu-panel add-category-panel';
  let busy=false;
  let saved=false;
  function setSaved(value) {
    saved=value;
    if (saved) root.open=false;
    trigger.textContent=saved?t('✓ 已添加'):busy?t('添加中…'):t('＋ 添加');
    root.classList.toggle('is-saved',saved);
    root.classList.toggle('is-busy',busy);
    trigger.setAttribute('aria-disabled',String(saved||busy||!canOpen()));
  }
  async function choose(choice) {
    if (busy||saved||!canOpen()) return;
    busy=true;
    root.open=false;
    setSaved(false);
    try { await onAdd(choice); setSaved(true); }
    catch (error) { onError(error); }
    finally { busy=false; setSaved(saved); }
  }
  function button(label,fn) {
    const node=doc.createElement('button');
    node.type='button';
    node.textContent=label;
    node.addEventListener('click',fn);
    return node;
  }
  function populate() {
    panel.replaceChildren();
    const heading=doc.createElement('div');
    heading.className='add-category-heading';
    heading.textContent=t('添加到类别');
    panel.append(heading);
    const choices=doc.createElement('div');
    choices.className='add-category-options';
    for(const category of getCategories()) {
      const option=button(categoryDisplayName(category),()=>choose({shelfId:category.id}));
      option.dataset.categoryId=category.id;
      choices.append(option);
    }
    panel.append(choices);
    const create=button(t('＋ 新建类别'),()=>{
      create.hidden=true;
      form.hidden=false;
      input.focus({preventScroll:true});
      positionReadingMenu(root);
    });
    create.dataset.newCategory='';
    create.className='add-new-category';
    const form=doc.createElement('form');
    form.className='add-category-create';
    form.hidden=true;
    const input=doc.createElement('input');
    input.placeholder=t('新类别名称');
    input.setAttribute('aria-label',t('新类别名称'));
    input.maxLength=40;
    input.required=true;
    const submit=doc.createElement('button');
    submit.type='submit';
    submit.textContent=t('新建并添加');
    form.append(input,submit);
    form.addEventListener('submit',event=>{
      event.preventDefault();
      const name=input.value.trim();
      if(!name) { input.setCustomValidity(t('请输入类别名称')); input.reportValidity(); input.setCustomValidity(''); return; }
      choose({name});
    });
    panel.append(create,form);
  }
  trigger.addEventListener('click',event=>{
    if(saved||busy||!canOpen()) { event.preventDefault(); return; }
    if(!root.open) populate();
  });
  root.addEventListener('toggle',()=>{
    if(!root.open) return;
    for(const other of doc.querySelectorAll('.reading-status-menu[open]')) if(other!==root) other.open=false;
    positionReadingMenu(root);
  });
  root.addEventListener('keydown',event=>{
    if(event.key==='Escape') { root.open=false; trigger.focus(); }
  });
  root.append(trigger,panel);
  setSaved(false);
  // External updates change only the trigger state, never rebuild an open menu.
  root.setSaved=setSaved;
  root.refresh=()=>setSaved(saved);
  return root;
}
