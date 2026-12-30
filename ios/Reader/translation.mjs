import {getLocale} from '../../src/i18n.mjs';
import {safeModelError} from '../../src/reader/ai-transport.mjs';
import {validTranslationInput,translationText} from '../../src/reader/translation.mjs';

// Options for installReaderView. Its selection controller owns the PDF.js
// range, copy action, per-selection language and dismissal. Only explicitly
// submitted text crosses the bridge. Account settings and keys stay native.
export function readerTranslation({send,signal,document,targetLanguage=getLocale()}){
  const unavailable=()=>({ok:false,error:'translation_unavailable'});
  let version=0,pending=false,click;
  // The shared controller invokes its handler synchronously on click. A
  // programmatic click or a previous gesture cannot authorize another send.
  document.addEventListener('click',event=>{
    click=event.isTrusted?event:null;
  },{capture:true,signal});
  function consume(...ids){
    const event=click;
    click=null;
    return event?.eventPhase&&ids.includes(event.target.closest?.('button')?.id);
  }
  async function cancelTranslation(){
    if(!pending)return;
    pending=false;
    const requestId=version++;
    try{await send('cancelTranslation',{requestId});}catch{/* The host may already be gone. */}
  }
  signal.addEventListener('abort',cancelTranslation,{once:true});
  document.getElementById('translation-target')?.addEventListener('change',cancelTranslation,{signal});
  const panel=document.getElementById('translation-panel');
  if(panel){
    // The shared controller also dismisses on scroll, Escape or a new selection.
    const observer=new document.defaultView.MutationObserver(()=>{if(panel.hidden)cancelTranslation();});
    observer.observe(panel,{attributes:true,attributeFilter:['hidden']});
    signal.addEventListener('abort',()=>observer.disconnect(),{once:true});
  }
  return {
    targetLanguage,
    cancelTranslation,
    async translate(text,target=targetLanguage){
      if(signal.aborted||!consume('selection-translate','translation-run'))return unavailable();
      cancelTranslation();
      if(!validTranslationInput(text,target))return {ok:false,error:'translation_invalid_text'};
      const request=++version;
      pending=true;
      try{
        const reply=await send('translate',{text,target,requestId:request});
        if(signal.aborted||request!==version)return unavailable();
        if(reply?.ok===false)return {ok:false,error:safeModelError({message:reply.error})};
        if(reply?.ok!==true)return unavailable();
        return {ok:true,text:translationText(reply.text)};
      }catch{return unavailable();}
      finally{if(request===version)pending=false;}
    },
    async openTranslationSettings(){
      // The host chooses the fixed account settings destination.
      if(signal.aborted||!consume('translation-settings'))return;
      try{await send('translationSettings');}catch{/* The reader may have closed. */}
    },
  };
}
