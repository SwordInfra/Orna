import {t} from './i18n.mjs';
import {createCategoryPicker} from './categories.mjs';
import {createPdfProgress,recordIcon} from './record-presentation.mjs';
import {createReadingStatusMenu,positionReadingMenu,renderReadingViews} from './reading-status-ui.mjs';

export function renderPopupViews(target,books,selected,onSelect){
  renderReadingViews(target,books,selected,onSelect);
  // Keep the compact filters and status buttons in sync without changing
  // the full library's labels.
  for(const [id,label] of [['unread',t('未读')],['finished',t('已读完')]]){
    const button=target.querySelector('[data-reading-view="'+id+'"]');
    button.firstChild.textContent=label;
    button.setAttribute('aria-label',button.textContent);
  }
  target.classList.toggle('dense',books.length>=1000);
}

export function updatePopupProgress(body,book,coverStatus){
  const {track}=createPdfProgress(body.ownerDocument,book,coverStatus);
  body.querySelector('.record-progress-track')?.remove();
  if(track)body.append(track);
}

function styleEditor(form,label){
  const doc=form.ownerDocument;
  form.classList.add('popup-name-editor');
  const caption=doc.createElement('label');
  caption.textContent=label;
  form.prepend(caption);
  const input=form.querySelector('input');
  let confirm=form.querySelector('button');
  if(!confirm){
    confirm=doc.createElement('button');
    confirm.type='submit';
    form.append(confirm);
  }
  confirm.textContent=t('确认');
  input.setAttribute('aria-label',label);
  input.addEventListener('input',()=>{confirm.disabled=!input.value.trim();});
}

function showShelfChoices(more,mount,shelves){
  const doc=mount.ownerDocument;
  const folder=doc.querySelector('#category-label svg')||recordIcon(doc,'folder');
  mount.querySelectorAll('.category-option').forEach((option,i)=>{
    option.dataset.optionId=shelves[i].id;
    option.title=option.textContent;
    const name=doc.createElement('span');
    name.textContent=option.textContent;
    option.replaceChildren(folder.cloneNode(true),name);
  });
  const create=doc.createElement('button');
  create.className='category-footer-action';
  create.type='button';
  const count=doc.createElement('small');
  count.textContent=t('共 {0} 个分类',shelves.length);
  const plus=doc.querySelector('#add-category-picker .category-footer-action svg');
  create.append(plus?.cloneNode(true)||'+',t('新建分类'),count);
  const form=mount.querySelector('.category-create');
  form.hidden=true;
  form.before(create);
  create.addEventListener('click',()=>{
    create.hidden=true;
    mount.querySelector('.category-options').hidden=true;
    styleEditor(form,t('新建分类'));
    form.hidden=false;
    form.querySelector('button').disabled=true;
    positionReadingMenu(more);
    form.querySelector('input').focus({preventScroll:true});
  });
  mount.querySelector('.category-trigger').click();
  positionReadingMenu(more);
  const selected=mount.querySelector('.is-selected')||create;
  selected.focus({preventScroll:true});
  selected.scrollIntoView?.({block:'nearest'});
}

// The picker listens for outside clicks. Keep it alive only while a user
// is choosing a destination, and read current shelves each time.
function installMovePicker(more,mount,book,{getShelves,createCategory,onMove,onError}){
  const move=more.querySelector('[data-move-category]');
  move.querySelector('.menu-action-label').textContent=t('移动分类');
  const summary=more.querySelector('summary');
  let picker;
  function close(){
    more.open=false;
    summary.focus({preventScroll:true});
  }
  more.addEventListener('toggle',()=>{
    if(!more.open){picker?.destroy();picker=undefined;}
  });
  mount.addEventListener('keydown',event=>{
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close();}
  },true);
  move.addEventListener('click',async()=>{
    if(mount.hidden)return;
    try{
      const stored=await getShelves();
      const shelves=stored.length?stored:[{id:'reading'}];
      if(!more.isConnected||!more.open||mount.hidden||picker)return;
      picker=createCategoryPicker(mount,{
        inline:true,getCategories:()=>shelves,createCategory,
        async onSelect(id){
          close();
          if(id!==book.shelfId){
            try{await onMove(id);}catch(error){onError(error);}
          }
        }
      });
      picker.select(book.shelfId);
      showShelfChoices(more,mount,shelves);
    }catch(error){close();onError(error);}
  });
}

export function createPopupMenus(doc,book,options){
  const {title,button,editorForm,onStatus,onError}=options;
  const status=createReadingStatusMenu(doc,book,{onStatus,onError});
  status.querySelector('[data-reading-status=unread] .menu-action-label').textContent=t('未读');
  status.querySelector('.status-chevron').replaceWith(recordIcon(doc,'chevronUp','status-chevron'));
  status.querySelector('[data-reading-status=finished] .menu-action-icon').replaceWith(recordIcon(doc,'check','menu-action-icon'));
  const bookmark=doc.querySelector('[data-view=add] svg')?.cloneNode(true);
  if(bookmark){
    bookmark.classList.add('menu-action-icon');
    status.querySelector('.menu-unread-dot').replaceWith(bookmark);
  }
  const current=status.querySelector('.reading-state');
  if(current.dataset.state==='unread'){
    current.textContent=t('未读');
    status.querySelector('summary').setAttribute('aria-label',t('阅读状态')+' · '+book.title+' · '+current.textContent);
  }

  const categoryMount=doc.createElement('div');
  categoryMount.className='popup-move-picker';
  const more=createReadingStatusMenu(doc,book,{combined:true,categoryMount,onError});
  const folder=doc.querySelector('#category-label svg')?.cloneNode(true);
  if(folder){
    folder.classList.add('menu-action-icon');
    more.querySelector('[data-move-category] .menu-action-icon').replaceWith(folder);
  }
  // Relocate the actual read and edit buttons, preserving their keyboard,
  // validation and duplicate-open handling.
  button.classList.remove('record-read');
  const rename=title.querySelector('.title-edit-button');
  rename.dataset.menuAction='rename';
  const pencil=rename.querySelector('svg');
  pencil.classList.add('menu-action-icon');
  for(const [control,label,icon] of [[button,t('继续阅读'),recordIcon(doc,'book','menu-action-icon')],[rename,t('重命名'),pencil]]){
    control.classList.add('menu-action');
    control.setAttribute('aria-label',label+' · '+book.title);
    control.replaceChildren(icon,label);
  }
  button.addEventListener('click',()=>{more.open=false;});
  styleEditor(editorForm,t('重命名'));
  more.querySelector('.reading-menu-panel').append(editorForm);
  rename.addEventListener('click',()=>{
    editorForm.querySelector('button').disabled=false;
    positionReadingMenu(more);
  });
  title.addEventListener('title-edit-end',event=>{
    more.open=false;
    if(!event.detail.blur)more.querySelector('summary').focus({preventScroll:true});
  });
  more.querySelector('.reading-menu-panel').prepend(button,rename);
  installMovePicker(more,categoryMount,book,options);
  return [status,more];
}
