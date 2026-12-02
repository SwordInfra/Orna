import { t } from './i18n.mjs';

// A single non-modal notification. New results replace the old message and
// restart its timer, without taking focus away from the current form.
export function createToast(doc, {timer=doc.defaultView}={}) {
  const root=doc.createElement('div');
  root.id='add-toast';
  root.className='result-toast';
  root.hidden=true;
  root.innerHTML=`
    <span class="result-toast-icon" aria-hidden="true">
      <svg data-toast-success viewBox="0 0 24 24"><path d="m5 12 4 4L19 6"/></svg>
      <svg data-toast-error viewBox="0 0 24 24"><path d="M12 7v6m0 4h.01"/></svg>
    </span>
    <span class="result-toast-message" data-toast-message role="status" aria-live="polite" aria-atomic="true"></span>
    <button class="result-toast-close" data-toast-close type="button"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button>`;
  const message=root.querySelector('[data-toast-message]');
  const close=root.querySelector('[data-toast-close]');
  close.setAttribute('aria-label',t('关闭'));
  doc.body.append(root);
  let pending;
  function cancelTimer(){
    if(pending!==undefined) timer.clearTimeout(pending);
    pending=undefined;
  }
  function dismiss(){
    cancelTimer();
    root.hidden=true;
    delete root.dataset.leaving;
    message.textContent='';
  }
  function show(kind,value,duration){
    cancelTimer();
    delete root.dataset.leaving;
    root.dataset.kind=kind;
    root.hidden=false;
    message.textContent=value;
    pending=timer.setTimeout(()=>{
      root.dataset.leaving='true';
      pending=timer.setTimeout(dismiss,160);
    },duration??(kind==='success'?2000:5000));
  }
  close.addEventListener('click',dismiss);
  return {
    success:(value,duration)=>show('success',value,duration),
    error:value=>show('error',value),
    clearError(){if(root.dataset.kind==='error') dismiss();},
    dismiss
  };
}
