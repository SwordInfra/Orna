import { MAX_RECORD_TITLE_LENGTH } from './core.mjs';

// The editor lives outside the record list so a storage refresh cannot
// discard a user's draft. Native dialog handles focus and Escape.
export function openRenameDialog(doc,book,onSave) {
  const existing=doc.querySelector('.rename-dialog');
  if(existing) return;
  const dialog=doc.createElement('dialog');
  dialog.className='rename-dialog';
  const form=doc.createElement('form');
  const heading=doc.createElement('h2');
  heading.id='rename-heading';
  heading.textContent='修改标题';
  dialog.setAttribute('aria-labelledby',heading.id);
  const label=doc.createElement('label');
  label.htmlFor='rename-title';
  label.textContent='标题';
  const input=doc.createElement('input');
  input.id='rename-title';
  input.type='text';
  input.value=book.title;
  input.maxLength=MAX_RECORD_TITLE_LENGTH;
  input.required=true;
  const error=doc.createElement('p');
  error.className='rename-error';
  error.setAttribute('role','status');
  const actions=doc.createElement('div');
  actions.className='rename-actions';
  const cancel=doc.createElement('button');
  cancel.className='outline';
  cancel.type='button';
  cancel.textContent='取消';
  const save=doc.createElement('button');
  save.className='primary';
  save.type='submit';
  save.textContent='保存';
  actions.append(cancel,save);
  form.append(heading,label,input,error,actions);
  dialog.append(form);
  doc.body.append(dialog);
  let busy=false;
  function validate() { save.disabled=busy||!input.value.trim()||input.value.trim().length>MAX_RECORD_TITLE_LENGTH; }
  input.addEventListener('input',()=>{error.textContent='';validate();});
  cancel.addEventListener('click',()=>dialog.close());
  dialog.addEventListener('cancel',event=>{if(busy)event.preventDefault();});
  dialog.addEventListener('close',()=>dialog.remove());
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if(save.disabled) return;
    busy=true;cancel.disabled=true;input.disabled=true;validate();
    try { await onSave(input.value.trim()); dialog.close(); }
    catch(e) { error.textContent=e.message; }
    finally { busy=false;cancel.disabled=false;input.disabled=false;validate(); }
  });
  validate();
  dialog.showModal();
  input.focus();
  input.select();
}
