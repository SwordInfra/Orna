import {getLocale,t} from '../../src/i18n.mjs';
import {registerSelectionPresentation} from '../../src/reader/selection-ui.mjs';
import {captureHighlight} from '../../src/reader/highlight-geometry.mjs';
import {safeModelError} from '../../src/reader/ai-transport.mjs';
import {validTranslationInput,translationText} from '../../src/reader/translation.mjs';

// This label is a local hint only. Never add a language guess to the request.
function sourceLanguage(text,locale){
  const language=/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)?'ja':
    /\p{Script=Hangul}/u.test(text)?'ko':/\p{Script=Han}/u.test(text)?'zh':
    /[A-Za-z]/.test(text)&&!/\p{L}/u.test(text.replace(/[A-Za-z]/g,''))?'en':null;
  return language&&Intl.DisplayNames?new Intl.DisplayNames([locale],{type:'language'}).of(language):'';
}

async function copyText(document,text){
  const win=document.defaultView;
  try{await win.navigator.clipboard.writeText(text);return;}catch{/* Some app origins lack Clipboard API access. */}
  const selected=win.getSelection();
  if(selected?.toString()===text&&document.execCommand?.('copy'))return;
  const field=document.createElement('textarea'),focused=document.activeElement;
  const previous=selected?.rangeCount?selected.getRangeAt(0).cloneRange():null;
  field.value=text;field.readOnly=true;
  field.style.cssText='position:fixed;left:-9999px;top:0;opacity:0';
  document.body.append(field);
  try{
    field.focus({preventScroll:true});field.select();field.setSelectionRange(0,text.length);
    if(!document.execCommand?.('copy'))throw Error('copy_failed');
  }finally{
    field.remove();
    focused?.focus({preventScroll:true});
    if(previous){selected.removeAllRanges();selected.addRange(previous);}
  }
}

// Keep the current selection in view without covering WebKit's edit menu.
function placeToolbar(document,bar,rect,range){
  const win=document.defaultView,viewport=win.visualViewport;
  const x=viewport?.offsetLeft||0,y=viewport?.offsetTop||0;
  const port=document.getElementById('scroller').getBoundingClientRect();
  const start=Math.max(x,port.left||0)+8;
  const end=Math.min(x+(viewport?.width||win.innerWidth),port.right||Infinity)-8;
  const top=Math.max(y,port.top||0,document.getElementById('toolbar')?.getBoundingClientRect().bottom||0)+8;
  const bottom=Math.min(y+(viewport?.height||win.innerHeight),port.bottom||Infinity,
    document.getElementById('navigation')?.getBoundingClientRect().top||Infinity)-8;
  bar.style.maxWidth=Math.max(0,end-start)+'px';
  const width=bar.offsetWidth,height=bar.offsetHeight;
  const lines=Array.from(range.getClientRects?.()??[]).filter(line=>
    line.width&&line.height&&line.bottom>top&&line.top<bottom&&line.right>start&&line.left<end);
  const first=lines[0]??rect,last=lines.at(-1)??rect;
  const above=first.top-height-(win.webkit?.messageHandlers?.reader?72:12);
  const below=last.bottom+12;
  const position=above>=top||below+height>bottom?above:below;
  bar.dataset.side=position===below?'below':'above';
  const line=position===below?last:first;
  const left=(line.left+line.right-width)/2;
  bar.style.top=Math.max(top,Math.min(position,bottom-height))+'px';
  bar.style.left=Math.max(start,Math.min(left,end-width))+'px';
}

// Keep offsets in the selected layout only. A reflowed page still has its
// hidden PDF text, in a potentially different order, under the article.
const textSelector='.pdf-page:not(.flowing) > .textLayer,.pdf-page.flowing > .flow-text';
function passageParts(document,range){
  const parts=[];
  for(const layer of document.getElementById('pages').querySelectorAll(textSelector)){
    if(!range.intersectsNode(layer))continue;
    const piece=range.cloneRange(),before=document.createRange();
    if(!layer.contains(piece.startContainer))piece.setStart(layer,0);
    if(!layer.contains(piece.endContainer))piece.setEnd(layer,layer.childNodes.length);
    before.selectNodeContents(layer);before.setEnd(piece.startContainer,piece.startOffset);
    const text=piece.toString();
    if(text)parts.push({page:Number(layer.parentElement.dataset.page),start:before.toString().length,text,
      reflow:layer.classList.contains('flow-text')});
  }
  return parts;
}

function passageRange(layer,{start,text}){
  const document=layer.ownerDocument,walker=document.createTreeWalker(layer,4);
  const range=document.createRange(),end=start+text.length;
  let offset=0;
  for(let node=walker.nextNode();node;node=walker.nextNode()){
    const next=offset+node.length;
    if(offset<=start&&start<next)range.setStart(node,start-offset);
    if(end<=next){
      range.setEnd(node,end-offset);
      return range.toString()===text?range:null;
    }
    offset=next;
  }
}

// Older WebKit versions lack Custom Highlights. Reuse the reader's clipping
// and run limits, projecting into percentages instead of document coordinates.
function markBoxes(page,layer,range){
  const viewport={width:100,height:100,convertToPdfPoint:(x,y)=>[x,y]};
  const boxes=captureHighlight(range,[[1,{node:page,text:layer,viewport}]]);
  return (boxes??[]).map(([,left,top,right,bottom])=>{
    const box=page.ownerDocument.createElement('i');
    box.className='translation-mark';
    Object.assign(box.style,{left:left+'%',top:top+'%',width:right-left+'%',height:bottom-top+'%'});
    page.append(box);return box;
  });
}

function trackPassage({document,signal,view,pageNode}){
  const win=document.defaultView,registry=win.CSS?.highlights,name='orna-translation';
  const highlight=registry?.set&&registry.delete&&win.Highlight?.prototype.add&&win.Highlight.prototype.clear?new win.Highlight():null;
  const scroller=document.getElementById('scroller');
  let current,locating,deadline,pulse,frame,boxes=[];
  const observer=new win.MutationObserver(()=>{
    if(!frame)frame=win.requestAnimationFrame(()=>paint());
  });
  function clear(){
    observer.disconnect();
    if(highlight){highlight.clear();registry.delete(name);}
    for(const box of boxes)box.remove();
    boxes=[];
  }
  function stop(){
    win.cancelAnimationFrame(frame);frame=null;
    win.clearTimeout(deadline);win.clearTimeout(pulse);
    current=null;locating=false;clear();
  }
  function align(page,line){
    const bounds=page.getBoundingClientRect(),port=scroller.getBoundingClientRect();
    const y=line?.top??bounds.top+current.y*bounds.height;
    scroller.scrollTop+=y-port.top-port.height*.3;
    if(line&&(line.left<port.left||line.right>port.right))
      scroller.scrollLeft+=line.left-port.left-Math.max(0,(port.width-line.width)/2);
  }
  function paint(initial=false){
    frame=null;
    clear();
    if(!current||signal.aborted)return;
    const first=pageNode(current.page);
    let line;
    for(const part of current.parts){
      const page=pageNode(part.page),layer=page?.querySelector(textSelector);
      if(!layer||part.reflow!==layer.classList.contains('flow-text'))continue;
      const range=passageRange(layer,part);
      if(!range)continue;
      if(highlight)highlight.add(range);
      else boxes.push(...markBoxes(page,layer,range));
      if(page===first)line=range.getClientRects?.()[0]||range.getBoundingClientRect();
    }
    if(highlight?.size)registry.set(name,highlight);
    if(locating&&first&&(initial||line))align(first,line);
    if(locating){
      // Closing the sidebar may invalidate a layer after the first frame.
      win.clearTimeout(pulse);
      if(line)pulse=win.setTimeout(stop,1500);
    }
    observer.observe(document.getElementById('pages'),{childList:true});
    for(const part of current.parts){
      const page=pageNode(part.page);
      if(page)observer.observe(page,{subtree:true,childList:true,characterData:true,attributeFilter:['data-rendered']});
    }
  }
  // A user's next gesture always wins over a late text-layer render.
  for(const event of ['pointerdown','wheel','keydown','touchmove'])
    document.addEventListener(event,()=>{if(locating)stop();},{capture:true,passive:true,signal});
  signal.addEventListener('abort',stop,{once:true});
  return {
    stop,
    show(anchor){stop();current=anchor;paint();},
    locate(anchor){
      stop();current=anchor;locating=true;
      frame=win.requestAnimationFrame(()=>{
        view.jump(anchor.page,'initial');
        deadline=win.setTimeout(stop,5000);
        paint(true);
      });
    },
  };
}

export function installMobileTranslation({document,signal,locale=getLocale(),view,openBookmark}){
  const $=id=>document.getElementById(id),win=document.defaultView;
  const panel=$('translation-panel'),source=$('translation-source'),from=$('translation-from');
  if(signal.aborted||!panel||!source)return;
  const pageNode=page=>$('pages').querySelector('.pdf-page[data-page="'+page+'"]');
  const run=$('translation-run'),close=$('translation-close');
  const passage=trackPassage({document,signal,view,pageNode});
  let origin;
  $('selection-bookmark')?.addEventListener('click',event=>{
    if(!event.isTrusted||!openBookmark||!origin?.range||$('selection-toolbar').hidden||signal.aborted)return;
    const selected=win.getSelection();
    if(!selected?.rangeCount||selected.isCollapsed||selected.toString()!==origin.text)return;
    const text=origin.text;
    selected.removeAllRanges();
    $('selection-toolbar').hidden=true;
    origin=null;
    openBookmark(text);
  },{signal});
  registerSelectionPresentation(document,{
    textSelector,
    copy:text=>copyText(document,text),
    capture({page,endPage,text},range){
      if(!Number.isSafeInteger(page)||page<1||!Number.isSafeInteger(endPage)||endPage<page)return false;
      const bounds=pageNode(page)?.getBoundingClientRect();
      if(!bounds)return false;
      const line=range.getClientRects?.()[0]||range.getBoundingClientRect();
      // Resizing a sidebar can destroy and rebuild both PDF.js text layers.
      // Keep a page-relative anchor even if the original DOM range is gone.
      passage.stop();
      origin={page,text,range:range.cloneRange(),y:Math.max(0,Math.min(1,(line.top-bounds.top)/Math.max(1,bounds.height)))};
      return true;
    },
    place:(bar,rect)=>placeToolbar(document,bar,rect,origin.range),
    present({text,page,endPage}){
      const pages=page===endPage?page:page+'–'+endPage;
      $('translation-page').textContent=(locale==='en'?'Original':'原文')+' · '+t('第 {0} 页',pages);
      source.textContent=text;
      const label=sourceLanguage(text,locale);
      from.hidden=!label;from.textContent=label?label+' →':'';
      if(origin.range){
        origin.parts=validTranslationInput(text,$('translation-target').value)?passageParts(document,origin.range):[];
        origin.range=null;
        passage.show(origin);
      }
      win.getSelection()?.removeAllRanges();
    },
    state(state){
      panel.dataset.state=state;
      panel.setAttribute('aria-busy',String(state==='loading'));
      run.hidden=state==='ready'||state==='loading';
      run.textContent=t(state==='error'?'重试':'翻译');
    },
    dismiss(){
      passage.stop();
      const selected=win.getSelection();
      if(origin&&selected?.rangeCount&&$('pages').contains(selected.anchorNode))selected.removeAllRanges();
      source.textContent=from.textContent=$('translation-page').textContent='';
      origin=null;
    },
  },signal);
  $('translation-locate').addEventListener('click',()=>{
    const anchor=origin;
    if(!anchor)return;
    close.click();
    passage.locate(anchor);
  },{signal});
  panel.addEventListener('cancel',()=>close.click(),{signal});
  const observer=new win.MutationObserver(()=>{if(panel.hidden&&source.textContent)close.click();});
  observer.observe(panel,{attributes:true,attributeFilter:['hidden']});
  signal.addEventListener('abort',()=>{observer.disconnect();origin=null;source.textContent='';},{once:true});
}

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
