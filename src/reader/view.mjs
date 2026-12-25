import {READER_PALETTES,normalizePalette,readerVisibleRects,visiblePage,resolveOutline,readerScale,PDF_CSS_SCALE,readerRasterOptions,READER_MAX_ACTIVE_PAGES,readerPageGeometry,readerPixelOffset} from './model.mjs';
import {renderReaderPage} from './render.mjs';
import {findReaderText,markReaderText} from './search.mjs';
import {t} from '../i18n.mjs';
import {readerInitialObservation} from './observations.mjs';
import {installToolbarOverlay} from './toolbar.mjs';
import {createReaderOutline} from './outline.mjs';
import {watchReaderResolution} from './resolution.mjs';
import {installSelectionUI} from './selection-ui.mjs';
import {installChatUI} from './chat-ui.mjs';
import {installHighlightUI} from './highlight-ui.mjs';

const labels={original:'原色',warm:'米色',green:'护眼',night:'夜间'};
export const READER_MAX_PAGES=20000;
export function installReaderView({pdf,source,title,TextLayer,initialPalette='original',initialPage,savePalette=()=>{},
  onPage=()=>{},reportSamePageJumps=false,onFirstPaint=()=>{},onSearchHit,onError=()=>{},onPageError,
  translate,openTranslationSettings,targetLanguage,highlights,chat}){
  const el=id=>document.getElementById(id);
  const root=document.documentElement, scroller=el('scroller'), pages=el('pages');
  const controller=new AbortController();
  const assistant=chat&&installChatUI({...chat,document,pdf,signal:controller.signal,getPage:()=>current,
    getLanguage:()=>targetLanguage,isActive:n=>active.has(n),openSettings:openTranslationSettings,
    beforeOpen(){toggle('palette-panel','palette-toggle',false);toggle('search-panel','search-toggle',false);}});
  const selection=installSelectionUI({document,scroller,signal:controller.signal,translate,openTranslationSettings,targetLanguage,quoteSelection:assistant?.quoteSelection});
  const hideSelection=selection.hide;
  function setTargetLanguage(language){targetLanguage=language;selection.setTargetLanguage(language);}
  const marks=highlights&&installHighlightUI({document,scroller,signal:controller.signal,highlights,hideSelection});
  const initial=readerInitialObservation(source,pdf.numPages,initialPage);
  let palette=normalizePalette(initialPalette),scale=1,current=initial.page,mode='auto',reference=null,availableWidth=0,availableHeight=0,observeInitial=initial.observe,painted=false;
  let epoch=0,searchEpoch=0,searchQuery='',matches=[],matchIndex=-1,scheduled=false,searchTimer,pendingMatch;
  let observer,stopResolution,rendering=false,closed=false;
  let raster=readerRasterOptions(globalThis.devicePixelRatio);
  const failed=new Set();
  const slots=[],active=new Map();let outlineTree;
  let pinnedPage=null,wanted=new Set();
  const palettePanel=el('palette-panel');
  const toolbar=installToolbarOverlay(document,controller.signal);
  function toggle(id,button,open){
    el(id).hidden=!open;el(button).setAttribute('aria-expanded',String(open));
    if(id!=='outline'){if(open)toolbar.show();else toolbar.release();}
  }
  function applyPalette(value,store){
    palette=normalizePalette(value);root.dataset.palette=palette;
    for(const [key,color] of Object.entries(READER_PALETTES[palette]))root.style.setProperty('--'+key,color);
    for(const button of palettePanel.querySelectorAll('button[data-palette]'))button.setAttribute('aria-pressed',String(button.dataset.palette===palette));
    if(store){Promise.resolve(savePalette(palette)).catch(()=>{});invalidate();}
  }
  for(const [key,colors] of Object.entries(READER_PALETTES)){
    const button=document.createElement('button'),swatch=document.createElement('span');
    button.type='button';button.dataset.palette=key;swatch.className='swatch';swatch.style.background=colors.paper;swatch.style.color=colors.pageInk;
    swatch.textContent='Aa';const caption=document.createElement('span');caption.textContent=t(labels[key]);
    button.append(swatch,caption);button.onclick=()=>{hideSelection();applyPalette(key,true);toggle('palette-panel','palette-toggle',false);el('palette-toggle').focus();};
    el('palette-grid').append(button);
  }
  el('palette-close').onclick=()=>{toggle('palette-panel','palette-toggle',false);el('palette-toggle').focus();};
  el('search-close').onclick=()=>{toggle('search-panel','search-toggle',false);el('search-toggle').focus();};
  applyPalette(palette,false);
  document.title=title;
  el('palette-toggle').onclick=()=>{toggle('search-panel','search-toggle',false);toggle('palette-panel','palette-toggle',palettePanel.hidden);};
  el('search-toggle').onclick=()=>{toggle('palette-panel','palette-toggle',false);toggle('search-panel','search-toggle',el('search-panel').hidden);if(!el('search-panel').hidden)el('search-input').focus();};
  function setOutline(open){toggle('outline','outline-toggle',open);if(mode!=='manual')fitViewport();}
  el('outline-toggle').onclick=()=>setOutline(el('outline').hidden);
  el('outline-close').onclick=()=>{setOutline(false);el('outline-toggle').focus();};
  function setCurrent(number,{fromJump=false}={}){
    const changed=current!==number;current=number;
    if(changed||fromJump)pendingMatch=null;
    if(document.activeElement!==el('page-number'))el('page-number').value=String(number);
    el('previous').disabled=number<=1;el('next').disabled=number>=pdf.numPages;
    outlineTree?.select(number);
    el('zoom-label').textContent=Math.round(scale/PDF_CSS_SCALE*100)+'%';
    if(changed||fromJump&&reportSamePageJumps){observeInitial=false;onPage(number,{fromJump});}
  }
  function jump(number,{restore=false}={}){
    if(!Number.isSafeInteger(number)||number<1||number>slots.length)return;
    slots[number-1].node.scrollIntoView({block:'start',inline:'nearest',behavior:'instant'});
    pinnedPage=number;
    setCurrent(number,{fromJump:!restore});el('page-number').value=String(number);schedule();
  }
  function discard(number){
    const state=active.get(number);if(!state)return;
    state.abort.abort();state.layer?.cancel();state.canvas.width=0;state.canvas.height=0;
    state.canvas.remove();state.text.remove();active.delete(number);delete slots[number-1].node.dataset.rendered;delete slots[number-1].node.dataset.pending;delete slots[number-1].node.dataset.painted;
    // Pending renders are cancelled; never call cleanup while a render owns the page.
    if(state.done)state.page?.cleanup();
  }
  function markText(){
    for(const [number,slot] of active){
      if(!onSearchHit){
        for(const span of slot.text.querySelectorAll('span')){
          const text=span.textContent??'';
          span.classList.toggle('match',!!searchQuery&&text.toLocaleLowerCase().includes(searchQuery));
        }
        continue;
      }
      if(!slot.done)continue;
      if((slot.marked??'')!==searchQuery){
        markReaderText(slot.layer,searchQuery);
        slot.marked=searchQuery;
      }
      // A distant result may not have a text layer until after the jump.
      // Consume the request once, so prefetch cannot pull the reader back.
      if(number===pendingMatch){
        pendingMatch=null;
        slot.text.querySelector('.match')?.scrollIntoView({block:'center',inline:'center',behavior:'instant'});
      }
    }
  }
  async function render(number,version,maxPixels){
    if(closed||version!==epoch||active.has(number)||failed.has(number))return;
    const slot=slots[number-1],state={abort:new AbortController(),canvas:document.createElement('canvas'),text:document.createElement('div')};
    state.maxPixels=maxPixels;
    state.canvas.width=state.canvas.height=0;
    state.text.className='textLayer';
    active.set(number,state);slot.node.dataset.pending='true';state.canvas.style.visibility='hidden';slot.node.append(state.canvas,state.text);
    try{
      const page=state.page=await pdf.getPage(number);
      if(state.abort.signal.aborted)return;
      const base=page.getViewport({scale:1});
      const beforeHeight=slot.node.getBoundingClientRect().height;
      const refit=reference===slot&&number===current&&mode!=='manual'&&
        (slot.width!==base.width||slot.height!==base.height);
      // All slots are centered on the widest page. Discovering a wider
      // neighbor must preserve the reader's horizontal position, even panned.
      const anchor=slot.width!==base.width?slots[current-1].node:null;
      const beforeLeft=anchor?.getBoundingClientRect().left;
      slot.width=base.width;slot.height=base.height;sizeSlot(slot);
      if(anchor)scroller.scrollLeft+=anchor.getBoundingClientRect().left-beforeLeft;
      // Pages above the current reading position can acquire their real
      // dimensions lazily. Keep the active page at its existing offset.
      const change=slot.node.getBoundingClientRect().height-beforeHeight;
      if(change){
        if(number<current)scroller.scrollTop+=change;
        schedule();
      }
      // The user can request a fit immediately after jumping to a page
      // whose placeholder still has the opening page's dimensions.
      if(refit){
        fitViewport(true);
        if(state.abort.signal.aborted)return;
      }
      alignSlot(slot);
      const colors=READER_PALETTES[palette];
      const {viewport,cssWidth,cssHeight,outputScale}=await renderReaderPage(page,state.canvas,{scale,...raster,maxPixels,signal:state.abort.signal,
        pageColors:palette==='original'?undefined:{background:colors.paper,foreground:colors.pageInk}});
      if(state.abort.signal.aborted||version!==epoch)return;
      state.capped=outputScale<raster.dpr;
      state.canvas.style.visibility='';slot.node.dataset.painted='true';delete slot.node.dataset.pending;
      if(!painted&&number===current){painted=true;onFirstPaint();}
      marks?.attach(number,{node:slot.node,text:state.text,viewport},state.abort.signal);
      state.text.style.setProperty('--total-scale-factor',String(viewport.scale));
      // Selection/search overlay follows the identical rounded canvas mapping.
      state.text.style.transform='scale('+cssWidth/viewport.width+','+cssHeight/viewport.height+')';
      const layer=state.layer=new TextLayer({textContentSource:page.streamTextContent(),container:state.text,viewport});
      await layer.render();state.done=true;markText();
      if(state.abort.signal.aborted)return;
      slot.node.dataset.rendered='true';
      if(observeInitial&&number===current&&number===initial.page){observeInitial=false;onPage(number);}
    }catch(error){
      if(!state.abort.signal.aborted&&!closed){
        failed.add(number);
        if(onPageError){
          const retry=()=>{
            if(closed||version!==epoch||!failed.delete(number))return;
            slot.node.replaceChildren();
            schedule();
          };
          onPageError(slot.node,retry);
        }else onError(error);
      }
    }
    finally{
      if(state.abort.signal.aborted){state.page?.cleanup();}
      if(!state.done&&active.get(number)===state){discard(number);}
    }
  }
  function sizeSlot(slot){
    const size=readerPageGeometry(slot.width*scale,slot.height*scale,raster.dpr);
    slot.node.style.width=size.width+'px';slot.node.style.height=size.height+'px';
    slot.node.style.left='';slot.node.style.top='';
  }
  function alignSlot(slot){
    // Centered flex items and scroll offsets can land on fractional device
    // pixels even when their dimensions are integral. Offset only the page,
    // not the surrounding flow or the user's scroll position.
    const node=slot.node,rect=node.getBoundingClientRect();
    for(const [axis,origin] of [['left',rect.left],['top',rect.top]]){
      const correction=readerPixelOffset(origin,raster.dpr);
      // Browser layout has subpixel quantization; don't chase tiny residuals.
      if(Math.abs(correction)>1/32)node.style[axis]=((parseFloat(node.style[axis])||0)+correction)+'px';
    }
  }
  function schedule(){
    if(scheduled||closed)return;scheduled=true;
    requestAnimationFrame(()=>{scheduled=false;void update();});
  }
  async function update(){
    if(closed||!slots.length)return;
    const top=scroller.getBoundingClientRect().top,height=scroller.clientHeight,bottom=top+height;
    const rects=readerVisibleRects(slots.length,i=>slots[i].node.getBoundingClientRect(),top,bottom);
    // Several complete pages can share the same scroll position. Preserve
    // the user's destination through small scrolls, but never restore an
    // old target after it leaves the viewport. Allow for subpixel rounding.
    if(pinnedPage!==null&&!rects.some(r=>r.page===pinnedPage&&r.top>=top-1&&r.bottom<=bottom+1)){
      pinnedPage=null;
    }
    const offset=scroller.scrollTop;
    if(pinnedPage===null&&offset>0&&scroller.scrollHeight-height-offset<=1&&rects.at(-1)?.page===slots.length){
      pinnedPage=slots.length;
    }
    const number=pinnedPage??visiblePage(rects,top,bottom);
    if(number)setCurrent(number);
    if(!painted&&slots[current-1]?.node.dataset.painted==='true'){painted=true;onFirstPaint();}
    // Give visible pages priority. Only prefetch when the normal window has room.
    wanted=new Set([current,...rects.map(r=>r.page)]);
    for(const n of [current-1,current+1]){
      if(wanted.size<READER_MAX_ACTIVE_PAGES&&n>=1&&n<=slots.length)wanted.add(n);
    }
    const maxPixels=Math.min(raster.maxPixels,Math.floor(raster.maxPixels*READER_MAX_ACTIVE_PAGES/wanted.size));
    for(const [n,state] of active){
      // Enforce the new budget before allocating. Keep full-density pages
      // that already fit, even if the visible count changes during scrolling.
      if(!wanted.has(n)||state.canvas.width*state.canvas.height>maxPixels||
         (state.maxPixels!==maxPixels&&(!state.done||state.capped)))discard(n);
    }
    for(const n of wanted)alignSlot(slots[n-1]);
    if(rendering)return;rendering=true;const version=epoch,batch=wanted;
    try{
      for(const n of batch){
        if(version!==epoch||closed||batch!==wanted)break;
        await render(n,version,maxPixels);
      }
    }finally{
      rendering=false;
      if(!closed&&[...wanted].some(n=>!active.has(n)&&!failed.has(n)))schedule();
    }
  }
  function invalidate(){
    hideSelection();
    const anchor=slots[current-1]?.node;
    const position=anchor?Math.max(0,(scroller.getBoundingClientRect().top-anchor.getBoundingClientRect().top)/Math.max(1,anchor.getBoundingClientRect().height)):0;
    epoch++;
    if(onPageError)for(const n of failed)slots[n-1].node.replaceChildren();
    failed.clear();for(const n of [...active.keys()])discard(n);
    for(const slot of slots){delete slot.node.dataset.rendered;sizeSlot(slot);}
    if(anchor){scroller.scrollTop+=anchor.getBoundingClientRect().top-scroller.getBoundingClientRect().top+position*anchor.getBoundingClientRect().height;pinnedPage=current;setCurrent(current);schedule();}
  }
  const modeLabels={auto:'自动缩放',width:'适应宽度',page:'适应页面',manual:'缩放'};
  const nextMode=()=>mode==='width'?'page':mode==='page'?'auto':'width';
  function updateMode(){
    const next=nextMode();
    el('fit').dataset.mode=mode;
    el('fit').title=t(modeLabels[next]);el('fit').setAttribute('aria-label',t(modeLabels[next]));
    el('zoom-label').title=t(modeLabels[mode]);
  }
  function zoom(multiplier){mode='manual';scale=Math.min(8,Math.max(.1,scale*multiplier));updateMode();invalidate();}
  function fitViewport(force=false){
    if(!reference)return;
    const width=scroller.clientWidth,height=scroller.clientHeight;
    const refit=force||width!==availableWidth;
    if(!refit&&height===availableHeight)return;
    availableWidth=width;availableHeight=height;
    const next=readerScale(mode,reference.width,reference.height,width,height);
    if(Math.abs(next-scale)<.0001){
      schedule();
      if(!refit)return; // Hiding toolbars changes only the height. Keep any pan.
    }else{
      scale=next;if(slots.length)invalidate();
    }
    // A new fit also undoes horizontal panning if the scale is unchanged.
    if(slots.length)scroller.scrollLeft=(scroller.scrollWidth-width)/2;
  }
  function resolutionChanged(dpr){
    if(closed||dpr===raster.dpr)return;
    raster=readerRasterOptions(dpr);
    invalidate();
  }
  function changeFit(next){
    mode=next;
    reference=slots[current-1]??reference;
    updateMode();fitViewport(true);
  }
  el('previous').onclick=()=>jump(current-1);el('next').onclick=()=>jump(current+1);
  el('page-number').onchange=()=>{jump(Number(el('page-number').value));el('page-number').value=String(current);};
  el('page-number').onkeydown=event=>{if(event.key==='Enter'){el('page-number').blur();}};
  el('zoom-out').onclick=()=>zoom(1/1.15);el('zoom-in').onclick=()=>zoom(1.15);
  el('fit').onclick=()=>changeFit(nextMode());
  scroller.addEventListener('scroll',schedule,{passive:true,signal:controller.signal});
  document.addEventListener('keydown',event=>{
    if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='f'){event.preventDefault();toggle('palette-panel','palette-toggle',false);toggle('search-panel','search-toggle',true);el('search-input').focus();}
    if(event.key==='Escape'){toggle('palette-panel','palette-toggle',false);toggle('search-panel','search-toggle',false);}
  },{signal:controller.signal});
  function showMatch(delta){
    if(!matches.length)return;
    selectMatch(matchIndex<0&&delta<0?matches.length-1:(matchIndex+delta+matches.length)%matches.length);
  }
  function selectMatch(index){
    matchIndex=index;
    el('search-count').textContent=(matchIndex+1)+' / '+matches.length;
    el('search-caption').hidden=false;el('search-prev').disabled=el('search-next').disabled=false;
    jump(matches[index]);
    if(onSearchHit)pendingMatch=matches[index];
    markText();
  }
  async function search(value){
    const query=value.trim().toLocaleLowerCase(),version=++searchEpoch;searchQuery=query;
    matches=[];matchIndex=-1;pendingMatch=null;el('search-count').textContent=query?'…':'';
    el('search-caption').hidden=true;el('search-prev').disabled=el('search-next').disabled=true;
    onSearchHit?.(null);
    markText();if(!query)return;
    try{
      for(let n=1;n<=pdf.numPages;n++){
        if(closed||version!==searchEpoch)return;
        const page=await pdf.getPage(n),content=await page.getTextContent();
        if(closed||version!==searchEpoch)return;
        const strings=content.items.map(x=>x.str??'');
        const hit=onSearchHit?findReaderText(strings,query):strings.join(' ').toLocaleLowerCase().includes(query);
        if(hit){
          const index=matches.push(n)-1;
          onSearchHit?.(n,hit.text,hit.offset,hit.length,()=>{if(!closed&&version===searchEpoch)selectMatch(index);});
        }
        if(!active.has(n))page.cleanup();
      }
      if(version!==searchEpoch||closed)return;
      if(!matches.length){
        el('search-count').textContent=t('未找到匹配项');el('search-caption').hidden=true;
      }else if(onSearchHit){
        // Touch clients show excerpts first. Typing must never move the
        // current page or replace saved progress before selecting a result.
        el('search-count').textContent=String(matches.length);
        el('search-caption').hidden=false;el('search-prev').disabled=el('search-next').disabled=false;
      }else showMatch(1);
    }catch(error){if(!closed&&version===searchEpoch)el('search-count').textContent=t('搜索失败，请重试。');}
  }
  el('search-panel').onsubmit=event=>{
    event.preventDefault();clearTimeout(searchTimer);const value=el('search-input').value;
    if(value.trim().toLocaleLowerCase()===searchQuery&&matches.length)showMatch(1);
    else void search(value);
  };
  el('search-prev').onclick=()=>showMatch(-1);
  el('search-input').oninput=()=>{
    clearTimeout(searchTimer);searchEpoch++;matches=[];matchIndex=-1;pendingMatch=null;
    el('search-clear').hidden=!el('search-input').value;el('search-prev').disabled=el('search-next').disabled=true;
    el('search-caption').hidden=true;el('search-count').textContent=el('search-input').value.trim()?'…':'';
    onSearchHit?.(null);
    searchQuery='';markText();searchTimer=setTimeout(()=>void search(el('search-input').value),220);
  };
  el('search-clear').onclick=()=>{el('search-input').value='';el('search-input').oninput();el('search-input').focus();};
  el('search-input').onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();if(matches.length)showMatch(event.shiftKey?-1:1);else{clearTimeout(searchTimer);void search(el('search-input').value);}}};

  const ready=(async()=>{
    if(pdf.numPages>READER_MAX_PAGES)throw Error(t('暂不支持超过 20,000 页的 PDF。'));
    let base;
    try{base=(await pdf.getPage(current)).getViewport({scale:1});}
    catch(error){
      if(!onPageError)throw error;
      // Even the saved page may be damaged. Give its error UI a slot and
      // let the normal renderer discover the sizes of the readable pages.
      base={width:scroller.clientWidth,height:scroller.clientHeight};
    }
    if(closed)return;
    reference={width:base.width,height:base.height};fitViewport(true);updateMode();
    const fragment=document.createDocumentFragment();
    for(let n=1;n<=pdf.numPages;n++){
      const node=document.createElement('div');node.className='pdf-page';node.dataset.page=String(n);
      const slot={node,width:base.width,height:base.height};slots.push(slot);sizeSlot(slot);fragment.append(node);
    }
    pages.append(fragment);el('total').textContent='/ '+pdf.numPages;
    for(const id of ['page-number','zoom-in','zoom-out','fit','search-toggle'])el(id).disabled=false;
    jump(current,{restore:true});
    observer=new ResizeObserver(()=>{if(mode!=='manual')fitViewport();else schedule();});observer.observe(scroller);stopResolution=watchReaderResolution({changed:resolutionChanged});
    resolutionChanged(globalThis.devicePixelRatio||1);
    schedule();
    void resolveOutline(pdf).then(outline=>{if(!closed&&outline.length){outlineTree=createReaderOutline(el('outline-items'),outline,{jump,translate:t});el('outline-toggle').disabled=false;setCurrent(current);}}).catch(()=>{});
  })();
  return {ready,setTargetLanguage,zoom,fitWidth:()=>changeFit('width'),close(){closed=true;epoch++;searchEpoch++;clearTimeout(searchTimer);controller.abort();observer?.disconnect();stopResolution?.();for(const n of [...active.keys()])discard(n);pages.replaceChildren();}};
}
