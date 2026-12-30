import {getLocale} from '../../src/i18n.mjs';
import {safeModelError} from '../../src/reader/ai-transport.mjs';
import {validTranslationInput,translationText} from '../../src/reader/translation.mjs';

// Options for installReaderView. Its selection controller owns the PDF.js
// range, copy action, per-selection language and dismissal. Only explicitly
// submitted text crosses the bridge. Account settings and keys stay native.
export function readerTranslation({send,signal,targetLanguage=getLocale()}){
  const unavailable=()=>({ok:false,error:'translation_unavailable'});
  let version=0;
  return {
    targetLanguage,
    async translate(text,target=targetLanguage){
      const request=++version;
      if(signal.aborted)return unavailable();
      if(!validTranslationInput(text,target))return {ok:false,error:'translation_invalid_text'};
      try{
        const reply=await send('translate',{text,target});
        if(signal.aborted||request!==version)return unavailable();
        if(reply?.ok===false)return {ok:false,error:safeModelError({message:reply.error})};
        if(reply?.ok!==true)return unavailable();
        return {ok:true,text:translationText(reply.text)};
      }catch{return unavailable();}
    },
    async openTranslationSettings(){
      // The host chooses the fixed account settings destination.
      if(signal.aborted)return;
      try{await send('translationSettings');}catch{/* The reader may have closed. */}
    },
  };
}
