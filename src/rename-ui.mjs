import { t, translateError } from './i18n.mjs';
import { MAX_RECORD_TITLE_LENGTH } from './core.mjs';

// Edit in place in the library, or in a supplied form in the popup.
// Storage refreshes are deferred until editing ends (see createMenuSafeRender).
export function createEditableTitle(doc,book,{onSave,onError=()=>{},titleClass='',onOpen,editorForm}={}) {
  const root=doc.createElement('span');
  root.className='inline-title-editor';
  const title=doc.createElement(onOpen?'button':'strong');
  title.className=titleClass;
  title.textContent=book.title;
  title.title=book.title;
  if(onOpen){title.type='button';title.classList.add('record-title-link');title.addEventListener('click',onOpen);}
  const pencil=doc.createElement('button');
  pencil.type='button';
  pencil.className='title-edit-button';
  pencil.title=t('修改标题');
  pencil.setAttribute('aria-label',t('修改标题：{0}',book.title));
  const ns='http://www.w3.org/2000/svg';
  const svg=doc.createElementNS(ns,'svg');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('fill','none');
  svg.setAttribute('stroke','currentColor');
  svg.setAttribute('stroke-width','1.7');
  svg.setAttribute('stroke-linecap','round');
  svg.setAttribute('stroke-linejoin','round');
  svg.setAttribute('aria-hidden','true');
  const path=doc.createElementNS(ns,'path');
  path.setAttribute('d','M15 5l4 4M4 20l4.5-1 12-12a2.8 2.8 0 0 0-4-4l-12 12L4 20z');
  svg.append(path);pencil.append(svg);
  const input=doc.createElement('input');
  input.type='text';
  input.className='inline-title-input';
  input.setAttribute('aria-label',t('新标题'));
  input.maxLength=MAX_RECORD_TITLE_LENGTH;
  input.hidden=true;
  let busy=false;
  let current=book.title;
  function finish({focus=false,blur=false}={}) {
    if(root.dataset.editing!=='true')return;
    delete root.dataset.editing;
    if(editorForm)editorForm.hidden=true;
    input.hidden=true;
    input.disabled=false;
    input.setCustomValidity('');
    title.hidden=false;
    pencil.hidden=false;
    if(focus)pencil.focus({preventScroll:true});
    root.dispatchEvent(new doc.defaultView.CustomEvent('title-edit-end',{bubbles:true,detail:{blur}}));
  }
  function startEditing(){
    if(root.dataset.editing==='true')return;
    root.dataset.editing='true';
    input.value=current;
    input.setCustomValidity('');
    if(editorForm)editorForm.hidden=false;
    title.hidden=!editorForm;pencil.hidden=true;input.hidden=false;
    input.focus({preventScroll:true});input.select();
  }
  pencil.addEventListener('click',event=>{event.preventDefault();event.stopPropagation();startEditing();});
  input.addEventListener('click',event=>event.stopPropagation());
  input.addEventListener('input',()=>input.setCustomValidity(''));
  if(editorForm){
    editorForm.hidden=true;
    editorForm.append(input);
    editorForm.addEventListener('focusout',event=>{
      if(!busy&&!editorForm.contains(event.relatedTarget))finish({blur:true});
    });
    editorForm.addEventListener('submit',event=>{event.preventDefault();save();});
  }else input.addEventListener('blur',()=>{if(!busy)finish({blur:true});});
  input.addEventListener('keydown',event=>{
    // Enter during Chinese/Japanese input composition must not commit.
    if(event.isComposing||event.keyCode===229)return;
    if(event.key!=='Enter'&&event.key!=='Escape')return;
    event.preventDefault();event.stopPropagation();
    if(busy)return;
    if(event.key==='Escape'){finish({focus:true});return;}
    save();
  });
  async function save(){
    if(busy||root.dataset.editing!=='true')return;
    const value=input.value.trim();
    if(!value||value.length>MAX_RECORD_TITLE_LENGTH){
      input.setCustomValidity(t('请输入 1–1024 个字符的标题。'));
      input.reportValidity();
      return;
    }
    if(value===current){finish({focus:true});return;}
    busy=true;
    input.readOnly=true;
    root.setAttribute('aria-busy','true');
    try{
      await onSave(value);
      current=value;
      title.textContent=value;title.title=value;
      pencil.setAttribute('aria-label',t('修改标题：{0}',value));
      finish({focus:true});
    }catch(error){
      input.setCustomValidity(translateError(error)||t('保存失败'));
      input.reportValidity();
      onError(error);
    }finally{
      busy=false;input.readOnly=false;
      root.removeAttribute('aria-busy');
    }
  }
  root.append(title,pencil);
  if(!editorForm)root.append(input);
  return root;
}
