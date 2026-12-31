import {selectionPosition} from './translation.mjs';
import {getLocale,t} from '../i18n.mjs';

// The bundled reader can supply a persistent panel without changing the
// extension's anchored popover or copying its selection/request controller.
const presentations=new WeakMap();
export function registerSelectionPresentation(document,options,signal){
 if(signal.aborted)return;
 presentations.set(document,options);
 signal.addEventListener('abort',()=>{if(presentations.get(document)===options)presentations.delete(document);},{once:true});
}
export const modelErrors={
 translation_not_configured:'请先配置 DeepSeek API Key。',
 translation_invalid_key:'DeepSeek API Key 无效，请检查配置。',
 translation_balance:'DeepSeek 余额不足。',
 translation_rate_limited:'DeepSeek 请求频繁，请稍后重试。',
 translation_model_error:'DeepSeek 模型不可用，请检查配置。',
 translation_invalid_text:'请选择不超过 6000 个字符的文本。',
 translation_permission:'请允许访问 DeepSeek 后重试。',
 translation_unavailable:'翻译暂不可用，请重试。'
};
export function installSelectionUI({document,scroller,signal,translate,openTranslationSettings,quoteSelection,targetLanguage=getLocale()}){
 const $=id=>document.getElementById(id),win=document.defaultView;
 const bar=$('selection-toolbar'),panel=$('translation-panel'),target=$('translation-target'),run=$('translation-run'),result=$('translation-result'),copy=$('translation-copy'),settings=$('translation-settings');
 if(!bar||!panel)return {hide(){},setTargetLanguage(){}};
 const copyLabel=$('selection-copy-label'),translateButton=$('selection-translate');
 const presentation=()=>presentations.get(document);
 if(!translate){translateButton.hidden=true;bar.querySelector('.selection-divider').hidden=true;}
 let selection=null,rect=null,reference=null,version=0,dragging=false,copyTimer;
 function clearTranslation(){
  version++;result.textContent='';run.disabled=false;copy.hidden=settings.hidden=true;
  presentation()?.state('idle');
 }
 function setTargetLanguage(language){
  // A manual choice belongs to the open selection, never to future translations.
  const follow=panel.hidden||target.value===targetLanguage;
  targetLanguage=language;
  if(follow&&target.value!==language){
   target.value=language;clearTranslation();
   if(!panel.hidden)place(panel);
  }
 }
 setTargetLanguage(targetLanguage);
 target.addEventListener('change',()=>{clearTranslation();place(panel);},{signal});
 function hide(){
  if(!selection&&bar.hidden&&panel.hidden)return;
  selection=null;reference=null;rect=null;bar.hidden=panel.hidden=true;clearTranslation();
  presentation()?.dismiss();
  clearTimeout(copyTimer);copyLabel.textContent=t('复制');
 }
 function layoutChanged(){
  if(!panel.hidden&&presentation())return;
  hide();
 }
 function place(node){
  if(!rect)return;
  if(presentation()){
   if(node===bar)presentation().place(bar,rect);
   return;
  }
  const bounds={left:0,top:0,right:win.innerWidth,bottom:win.innerHeight};
  const p=selectionPosition(rect,bounds,node.offsetWidth,node.offsetHeight);
  node.style.left=p.left+'px';node.style.top=p.top+'px';
 }
 function capture(){
  if(signal.aborted||dragging||!panel.hidden)return;
  const selected=win.getSelection();if(!selected||selected.isCollapsed||!selected.rangeCount){hide();return;}
  const range=selected.getRangeAt(0);
  const inText=node=>scroller.contains(node)&&(node.nodeType===1?node:node.parentElement)?.closest(presentation()?.textSelector??'.textLayer');
  if(!inText(range.startContainer)||!inText(range.endContainer)){hide();return;}
  const value=selected.toString();if(!value.trim()){hide();return;}
  rect=range.getBoundingClientRect();if(!rect.width||!rect.height){hide();return;}
  const pageOf=node=>Number((node.nodeType===1?node:node.parentElement)?.closest('.pdf-page')?.dataset.page);
  reference={text:value,page:pageOf(range.startContainer),endPage:pageOf(range.endContainer)};
  const layout=presentation();
  if(layout&&!layout.capture(reference,range)){hide();return;}
  selection=value;bar.hidden=false;place(bar);
 }
 function own(node){return bar.contains(node)||panel.contains(node);}
 document.addEventListener('pointerdown',event=>{
  if(own(event.target))return;
  if(!panel.hidden&&presentation()&&scroller.contains(event.target))return;
  // A native long press can hand the pointer to WebKit. Selection changes
  // continue even if the document never receives pointerup/pointercancel.
  hide();dragging=scroller.contains(event.target)&&!(presentation()&&event.pointerType==='touch');
 },{signal});
 document.addEventListener('pointerup',event=>{dragging=false;if(scroller.contains(event.target))win.requestAnimationFrame(capture);},{signal});
 document.addEventListener('pointercancel',()=>{dragging=false;if(presentation())win.requestAnimationFrame(capture);},{signal});
 document.addEventListener('selectionchange',()=>{if(!dragging&&panel.hidden)win.requestAnimationFrame(capture);},{signal});
 if(presentation()&&win.getSelection()?.rangeCount)win.requestAnimationFrame(capture);
 document.addEventListener('keyup',event=>{if(!own(event.target)&&event.key!=='Escape')win.requestAnimationFrame(capture);},{signal});
 document.addEventListener('keydown',event=>{
  if(event.key!=='Escape'||event.defaultPrevented)return;
  if(!panel.hidden&&win.CSS?.supports?.('selector(:open)')&&target.matches(':open'))return;
  hide();
 },{signal});
 bar.addEventListener('pointerdown',event=>event.preventDefault(),{signal});
 scroller.addEventListener('scroll',layoutChanged,{passive:true,signal});win.addEventListener('resize',layoutChanged,{signal});
 const writeCopy=text=>presentation()?.copy(text)??win.navigator.clipboard.writeText(text);
 $('selection-copy').onclick=async()=>{
  if(!selection)return;
  const current=reference;
  try{
   await writeCopy(selection);
   if(reference!==current||bar.hidden)return;
   copyLabel.textContent=t('已复制');clearTimeout(copyTimer);
   copyTimer=setTimeout(()=>{if(reference===current)hide();},700);
  }
  catch{if(reference===current&&!bar.hidden){copyLabel.textContent=t('复制失败');place(bar);}}
 };
 if(quoteSelection){
  const button=$('selection-chat');
  button.hidden=false;
  button.onclick=()=>{
   if(!reference)return;
   const quote=reference;
   hide();win.getSelection()?.removeAllRanges();
   quoteSelection(quote);
  };
 }
 async function translateSelection(){
  if(!selection||!translate||run.disabled)return;
  clearTimeout(copyTimer);
  const nonce=++version,text=selection;
  bar.hidden=true;panel.hidden=false;result.textContent=t('正在翻译…');copy.hidden=settings.hidden=true;run.disabled=true;copy.textContent=t('复制译文');place(panel);
  presentation()?.present(reference);
  presentation()?.state('loading');
  let reply;
  try{reply=await translate(text,target.value);}catch{reply={ok:false,error:'translation_unavailable'};}
  if(nonce!==version||signal.aborted||panel.hidden)return;
  run.disabled=false;
  if(reply?.ok&&typeof reply.text==='string'&&reply.text.trim()){result.textContent=reply.text;copy.hidden=false;}
  else{result.textContent=t(modelErrors[reply?.error]||modelErrors.translation_unavailable);settings.hidden=!['translation_not_configured','translation_invalid_key','translation_model_error'].includes(reply?.error);}
  presentation()?.state(copy.hidden?'error':'ready');
  place(panel);
 }
 translateButton.onclick=()=>{target.value=targetLanguage;return translateSelection();};
 run.onclick=translateSelection;
 $('translation-close').onclick=hide;
 settings.onclick=()=>openTranslationSettings?.();
 copy.onclick=async()=>{const current=version;try{await writeCopy(result.textContent);if(current===version)copy.textContent=t('已复制');}catch{if(current===version)copy.textContent=t('复制失败');}};
 signal.addEventListener('abort',hide,{once:true});return {hide:layoutChanged,setTargetLanguage};
}
