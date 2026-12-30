import {installMarks} from './marks.mjs';

const labels={
  'zh-CN':['书中高亮','只读','译文','定位原文'],
  'zh-TW':['書中螢光標示','唯讀','譯文','定位原文'],
  ja:['ハイライト','読み取り専用','訳文','原文を表示'],
  en:['Highlights','Read only','Translation','Show original'],
};

export function installReadingSheets({document,view,highlights,signal,locale}){
  const el=id=>document.getElementById(id),win=document.defaultView;
  const [title,mode,result,locate]=labels[locale]||labels.en;
  el('marks-title').textContent=title;
  el('marks-mode').textContent=mode;
  el('result-label').textContent=result;
  el('translation-locate').querySelector('span').textContent=locate;
  const panel=el('marks-panel'),toggle=el('marks-toggle'),translation=el('translation-panel');
  const media=win.matchMedia('(min-width:760px) and (min-height:500px)');
  const wide=()=>media.matches;
  const marks=installMarks({document,view,highlights,signal,locale,wide,close});

  function close(){
    if(panel.hidden)return;
    panel.hidden=true;
    toggle.setAttribute('aria-expanded','false');
    marks.hide();
  }
  function dismiss(){
    if(!translation.hidden)el('translation-close').click();
    close();
  }
  function open(){
    if(!translation.hidden)el('translation-close').click();
    if(!el('outline').hidden)el('outline-close').click();
    panel.hidden=false;
    toggle.setAttribute('aria-expanded','true');
    marks.open();
  }
  toggle.disabled=false;
  toggle.addEventListener('click',()=>panel.hidden?open():close(),{signal});
  el('marks-close').addEventListener('click',close,{signal});
  el('reading-veil').addEventListener('click',dismiss,{signal});
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&!event.isComposing)close();
  },{signal});
  // Keep the PDF usable beside the inspector. In compact layouts the
  // bottom sheet is modal, including after a Split View size change.
  function reconcile(){
    if(!translation.hidden){
      close();
      if(!el('outline').hidden)el('outline-close').click();
    }
    const sheet=translation.hidden?panel:translation;
    const modal=!sheet.hidden&&!wide();
    for(const id of ['toolbar','workspace','navigation','selection-toolbar'])el(id).inert=modal;
    sheet.setAttribute('aria-modal',String(modal));
  }
  const observer=new win.MutationObserver(changes=>{
    if(changes.some(({target})=>!target.hidden&&target!==panel&&target!==translation))dismiss();
    reconcile();
  });
  for(const sheet of [panel,translation,el('outline'),el('search-panel'),el('palette-panel')]){
    observer.observe(sheet,{attributes:true,attributeFilter:['hidden']});
  }
  media.addEventListener('change',reconcile,{signal});
  signal.addEventListener('abort',()=>observer.disconnect(),{once:true});
  for(const sheet of [panel,translation]){
    let start;
    sheet.addEventListener('touchstart',event=>{
      const y=event.touches[0].clientY;
      start=!wide()&&event.touches.length===1&&y-sheet.getBoundingClientRect().top<68?y:null;
    },{signal,passive:true});
    sheet.addEventListener('touchend',event=>{
      if(start!=null&&!event.touches.length&&event.changedTouches[0].clientY-start>56)dismiss();
      start=null;
    },{signal,passive:true});
  }
  return marks;
}
