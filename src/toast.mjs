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
      <svg data-toast-warning viewBox="0 0 24 24"><path d="M18 19H7a5 5 0 0 1-1-10 6 6 0 0 1 11-2 6 6 0 0 1 1 12zM12 10v3m0 3h.01"/></svg>
      <svg data-toast-error viewBox="0 0 24 24"><path d="M12 7v6m0 4h.01"/></svg>
    </span>
    <div class="result-toast-body"><span class="result-toast-message" data-toast-message role="status" aria-live="polite" aria-atomic="true"></span><p data-toast-detail hidden></p><a data-toast-manage href="https://swordlab.dev/console/orna/subscription/" target="_blank" rel="noopener noreferrer" hidden>管理订阅 ↗</a></div>
    <button class="result-toast-close" data-toast-close type="button"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button>`;
  const message=root.querySelector('[data-toast-message]');
  const detail=root.querySelector('[data-toast-detail]'),manage=root.querySelector('[data-toast-manage]');
  manage.textContent=t('管理订阅')+' ↗';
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
    message.textContent=detail.textContent='';detail.hidden=manage.hidden=true;
  }
  function show(kind,value,duration,description=''){
    cancelTimer();
    delete root.dataset.leaving;
    root.dataset.kind=kind;
    root.hidden=false;
    message.textContent=value;detail.textContent=description;detail.hidden=manage.hidden=kind!=='warning';
    pending=timer.setTimeout(()=>{
      root.dataset.leaving='true';
      pending=timer.setTimeout(dismiss,160);
    },duration??(kind==='success'?2000:5000));
  }
  close.addEventListener('click',dismiss);
  return {
    success:(value,duration)=>show('success',value,duration),
    error:value=>show('error',value),
    warning:(value,description)=>show('warning',value,6000,description),
    clearError(){if(root.dataset.kind==='error') dismiss();},
    clearWarning(){if(root.dataset.kind==='warning') dismiss();},
    dismiss
  };
}
