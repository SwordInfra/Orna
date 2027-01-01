import {READER_PALETTES,normalizePalette,readerVisibleRects,visiblePage,resolveOutline,readerScale,fitReaderScale,PDF_CSS_SCALE,readerRasterOptions,READER_MAX_ACTIVE_PAGES,readerPageGeometry,readerPixelOffset} from './model.mjs';
import {renderReaderPage} from './render.mjs';
import {t} from '../i18n.mjs';
import {readerInitialObservation} from './observations.mjs';
import {installToolbarOverlay} from './toolbar.mjs';
import {createReaderOutline} from './outline.mjs';
import {watchReaderResolution} from './resolution.mjs';
import {installReaderSearch} from './search-ui.mjs';

const labels={original:'原色',warm:'米色',green:'护眼',night:'夜间'};
export const READER_MAX_PAGES=20000;
export function installReaderView({pdf,source,title,TextLayer,initialPalette='original',initialPage,savePalette=()=>{},
  onPage=()=>{},onFirstPaint=()=>{},onPresented=()=>{},onSearchHit,onFindChange,beforeJump,onError=()=>{},onPageError,
  translate,openTranslationSettings,targetLanguage,chat,contentFit,canvasCache,retainNearby=false,illustrationBudget}){
  const el=id=>document.getElementById(id);
  const root=document.documentElement, scroller=el('scroller'), pages=el('pages');
  const controller=new AbortController();
  let selection;
  const hideSelection=()=>selection?.hide();
  function setTargetLanguage(language){targetLanguage=language;selection?.setTargetLanguage(language);}
  async function firstPaint(){
    painted=true;
    onFirstPaint();
    // Give the browser a chance to present the canvas before building
    // the text layer, loading tools or starting background writes.
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    if(closed)return;
    onPresented();
    if(!onPageError)loadOutline();
    if(!el('selection-toolbar'))return;
    void import('./reading-tools.mjs').then(({installChatUI,installSelectionUI})=>{
      if(closed)return;
      const assistant=chat&&installChatUI({...chat,document,pdf,signal:controller.signal,getPage:()=>current,
        getLanguage:()=>targetLanguage,isActive:n=>active.has(n),openSettings:openTranslationSettings,
        beforeOpen(){toggle('palette-panel','palette-toggle',false);toggle('search-panel','search-toggle',false);}});
      selection=installSelectionUI({document,scroller,signal:controller.signal,translate,openTranslationSettings,targetLanguage,quoteSelection:assistant?.quoteSelection});
    }).catch(()=>{if(!closed&&chat)el('chat-toggle').hidden=true;});
  }
  let marks;
  async function attachHighlights(bridge){
    if(!bridge||marks||closed)return;
    const tools=await import('./reading-tools.mjs').catch(()=>null);
    if(!tools||closed||marks)return;
    observeHighlights(tools.installHighlightUI({document,scroller,signal:controller.signal,highlights:bridge,hideSelection}),controller.signal);
  }
  // A read-only client supplies its own decoration without loading editing
  // controls. Both use the same live viewports and page eviction signals.
  function observeHighlights(layer,signal){
    if(marks||closed||signal.aborted)return;
    marks=layer;
    marks.pageChanged?.(current);
    signal.addEventListener('abort',()=>{marks=null;},{once:true});
    for(const [number,state] of active){
      if(state.viewport)marks.attach(number,{node:slots[number-1].node,text:state.text,viewport:state.viewport},state.abort.signal);
    }
  }
  const initial=readerInitialObservation(source,pdf.numPages,initialPage);
  let palette=normalizePalette(initialPalette),scale=1,current=initial.page,mode=contentFit?'content':'auto',reference=null,availableWidth=0,availableHeight=0,observeInitial=initial.observe,painted=false;
  let adapt=false;
  let epoch=0,scheduled=false;
  let observer,stopResolution,rendering=false,closed=false;
  let raster=readerRasterOptions(globalThis.devicePixelRatio);
  const failed=new Set();
  const slots=[],active=new Map();let outlineTree;
  let pinnedPage=null,wanted=new Set();
  const palettePanel=el('palette-panel');
  const toolbar=installToolbarOverlay(document,controller.signal);
  const back=el('reading-back'),positions=[];
  let series=null;
  back.disabled=true;
  const search=installReaderSearch({document,pdf,scroller,signal:controller.signal,jump:n=>jump(n,'search'),active,onSearchHit,onFindChange,
    onSearchEnd(){if(series==='search')series=null;},
    collapse:()=>toggle('search-panel','search-toggle',false,{keepSearch:true})});
  function toggle(id,button,open,{keepSearch=onFindChange&&search.hasSelection}={}){
    if(id==='search-panel'&&!open&&!keepSearch)search.clear();
    el(id).hidden=!open;el(button).setAttribute('aria-expanded',String(open));
    if(id!=='outline'){if(open)toolbar.show();else toolbar.release();}
  }
  function showFindResults(){
    if(closed)return;
    toggle('palette-panel','palette-toggle',false);
    toggle('search-panel','search-toggle',true);
  }
  function endFind(){
    toggle('search-panel','search-toggle',false,{keepSearch:false});
  }
  function applyPalette(value,store){
    palette=normalizePalette(value);root.dataset.palette=palette;
    for(const [key,color] of Object.entries(READER_PALETTES[palette]))root.style.setProperty('--'+key,color);
    for(const button of palettePanel.querySelectorAll('button[data-palette]'))button.setAttribute('aria-pressed',String(button.dataset.palette===palette));
    if(store){Promise.resolve(savePalette(palette)).catch(()=>{});invalidate();}
  }
  for(const [key,colors] of Object.entries(READER_PALETTES)){
    const button=document.createElement('button'),swatch=document.createElement('span');
    button.type='button';button.dataset.palette=key;swatch.className='swatch';
    button.style.setProperty('--sample-paper',colors.paper);
    button.style.setProperty('--sample-ink',colors.pageInk);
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
    if(document.activeElement!==el('page-number'))el('page-number').value=String(number);
    el('previous').disabled=number<=1;el('next').disabled=number>=pdf.numPages;
    outlineTree?.select(number);
    el('zoom-label').textContent=Math.round(slotScale(slots[current-1])/PDF_CSS_SCALE*100)+'%';
    // A deliberate return to the same page can supersede an offline turn.
    // Initial restoration and layout updates leave fromJump false.
    if(changed||fromJump){
      observeInitial=false;
      onPage(number,{fromJump});
      marks?.pageChanged?.(number);
    }
  }
  // Match the stable scroll padding used by scrollIntoView even in quiet mode.
  function readingInset(){
    return contentFit?parseFloat(getComputedStyle(scroller).scrollPaddingTop)||0:0;
  }
  // Page-relative coordinates survive zoom, rotation, and lazy measurement
  // of preceding pages. Preserve the horizontal center for panned pages.
  function position(){
    const rect=slots[current-1].node.getBoundingClientRect(),view=scroller.getBoundingClientRect();
    const padding=readingInset();
    const inset=rect.top-view.top-padding,space=scroller.clientHeight-padding-rect.height;
    // Several whole pages can be visible. Preserve the placement within
    // the spare space, which may disappear after zooming in.
    return {page:current,x:(view.left+scroller.clientWidth/2-rect.left)/rect.width,
      y:-inset/rect.height,space,placement:inset>=0&&inset<=space+1?Math.min(1,inset/Math.max(1,space)):null};
  }
  function displacement(node,point){
    const rect=node.getBoundingClientRect(),view=scroller.getBoundingClientRect();
    const padding=readingInset();
    const space=scroller.clientHeight-padding-rect.height;
    let offset=point.y*rect.height;
    if(point.placement!==null)offset=-point.placement*Math.max(0,space);
    // Shrinking a tall page can put the following page under the viewport
    // center. Keep the saved text visible without changing the active page.
    else if(space!==point.space)offset=Math.max(0,Math.min(offset,-space));
    return {dy:rect.top-view.top-padding+offset,dx:rect.left-view.left+point.x*rect.width-scroller.clientWidth/2};
  }
  function jump(number,kind='destination',point){
    if(closed||!Number.isSafeInteger(number)||number<1||number>slots.length)return;
    const node=slots[number-1].node;
    const group=kind==='search'||kind==='scrub'?kind:null;
    // One return point per search or slider gesture, even across many pages.
    const remember=kind==='destination'||kind==='highlight'||(group&&group!==series);
    const origin=remember?position():null;
    // Capture the reading position before a client switches layouts to
    // reveal PDF coordinates. Keep the inverse with that same history item.
    const restore=beforeJump?.(kind);
    const top=scroller.scrollTop,left=scroller.scrollLeft;
    if(kind!=='search')search.cancelNavigation();
    if(point){
      const align=()=>{
        const {dx,dy}=displacement(node,point);
        scroller.scrollTop+=dy;
        scroller.scrollLeft+=dx;
      };
      point.restore?.(node,align);
      align();
    }else node.scrollIntoView({block:'start',inline:'nearest',behavior:'instant'});
    const moved=number!==current||Math.abs(top-scroller.scrollTop)>1||Math.abs(left-scroller.scrollLeft)>1;
    // A same-page match can still scroll when its text or mark layer arrives.
    series=group;
    if(origin&&!moved&&kind==='scrub')series=null;
    if(origin&&(moved||kind==='search'||kind==='highlight')){
      if(restore)origin.restore=restore;
      positions.push(origin);
      if(positions.length>50)positions.shift();
      back.disabled=false;
    }
    pinnedPage=number;
    setCurrent(number,{fromJump:kind!=='initial'});el('page-number').value=String(number);schedule();
  }
  back.onclick=()=>{
    const point=positions.pop();
    if(!point||closed)return;
    back.disabled=!positions.length;
    endFind();
    jump(point.page,'back',point);
  };
  function scrub(number){jump(number,'scrub');}
  function endScrub(){
    if(series!=='scrub')return;
    series=null;
    const origin=positions.at(-1);
    if(origin?.page!==current)return;
    const {dx,dy}=displacement(slots[current-1].node,origin);
    if(Math.abs(dx)<=1&&Math.abs(dy)<=1){
      positions.pop();
      back.disabled=!positions.length;
    }
  }
  function discard(number){
    const state=active.get(number);if(!state)return;
    search.detach(number);
    state.abort.abort();state.layer?.cancel();state.canvas.width=0;state.canvas.height=0;
    state.canvas.remove();state.text.remove();active.delete(number);delete slots[number-1].node.dataset.rendered;delete slots[number-1].node.dataset.pending;delete slots[number-1].node.dataset.painted;
    // Pending renders are cancelled; never call cleanup while a render owns the page.
    if(state.done)state.page?.cleanup();
    if(illustrationBudget&&state.page?.imageCoordinates)state.page.imageCoordinates=null;
  }
  // Never fetch a page just to fill this cache. Keep completed canvases and
  // their live text layers for short reversals, within the existing pixel cap.
  function trimNearby(reserve=0){
    let available=raster.maxPixels*READER_MAX_ACTIVE_PAGES-reserve;
    const extra=[];
    for(const [n,state] of active){
      const pixels=state.canvas.width*state.canvas.height;
      if(wanted.has(n))available-=pixels;
      else extra.push({n,pixels,distance:Math.abs(n-current)});
    }
    available=Math.min(available,raster.maxPixels);
    extra.sort((a,b)=>a.distance-b.distance);
    for(const {n,pixels,distance} of extra){
      if(distance>3||pixels>available)discard(n);
      else available-=pixels;
    }
  }
  function measurePage(slot,number,page){
    const base=page.getViewport({scale:1});
    if(slot.width===base.width&&slot.height===base.height)return;
    const beforeHeight=slot.node.getBoundingClientRect().height;
    const refit=reference===slot&&number===current&&mode!=='manual';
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
    if(refit)fitViewport(true);
  }
  async function render(number,version,maxPixels,openingPage){
    if(closed||version!==epoch||active.has(number)||failed.has(number))return;
    const slot=slots[number-1],state={abort:new AbortController(),canvas:document.createElement('canvas'),text:document.createElement('div')};
    state.maxPixels=maxPixels;
    state.canvas.width=state.canvas.height=0;
    state.text.className='textLayer';
    active.set(number,state);slot.node.dataset.pending='true';state.canvas.style.visibility='hidden';slot.node.append(state.canvas,state.text);
    try{
      const page=state.page=openingPage??await pdf.getPage(number);
      if(state.abort.signal.aborted)return;
      if(!openingPage){
        measurePage(slot,number,page);
        if(state.abort.signal.aborted)return;
        alignSlot(slot);
      }
      const colors=READER_PALETTES[palette];
      const openingCache=openingPage&&palette==='original'?canvasCache:undefined;
      if(openingCache)state.abort.signal.addEventListener('abort',openingCache.close,{once:true});
      // A single raster pass leaves enough pixels for the first content fit.
      // Later renders know this page's margins and use the exact scale.
      const measure=adaptPage(slot)&&slot.boost===undefined;
      const renderScale=measure?Math.min(8,slotScale(slot)*contentFit.maxZoom):slotScale(slot);
      if(retainNearby)trimNearby(maxPixels);
      let {viewport,cssWidth,cssHeight,outputScale}=await renderReaderPage(page,state.canvas,{scale:renderScale,...raster,maxPixels,signal:state.abort.signal,openingCache,
        recordImages:!!illustrationBudget,
        pageColors:palette==='original'?undefined:{background:colors.paper,foreground:colors.pageInk}});
      if(state.abort.signal.aborted||version!==epoch)return;
      if(measure){
        try{slot.boost=Math.min(contentFit.maxZoom,contentFit.measure(state.canvas,colors.paper));}
        catch{slot.boost=1;} // A canvas readback failure should never block a page.
        const before=slot.node.getBoundingClientRect(),oldWidth=scroller.scrollWidth;
        if(slot.boost>1){
          sizeSlot(slot);
          scroller.scrollLeft+=(scroller.scrollWidth-oldWidth)/2;
          if(number<current)scroller.scrollTop+=slot.node.getBoundingClientRect().height-before.height;
          alignSlot(slot);schedule();
        }
        cssWidth=parseFloat(slot.node.style.width);
        cssHeight=parseFloat(slot.node.style.height);
        state.canvas.style.width=slot.node.style.width;
        state.canvas.style.height=slot.node.style.height;
      }
      state.capped=outputScale<raster.dpr;
      state.canvas.style.visibility='';slot.node.dataset.painted='true';delete slot.node.dataset.pending;
      if(!painted&&number===current){
        await firstPaint();
        if(state.abort.signal.aborted||version!==epoch)return;
        void openingCache?.save(state.canvas,state.abort.signal);
      }
      state.viewport=viewport;
      marks?.attach(number,{node:slot.node,text:state.text,viewport},state.abort.signal);
      state.text.style.setProperty('--total-scale-factor',String(viewport.scale));
      const layer=state.layer=new TextLayer({textContentSource:page.streamTextContent(),container:state.text,viewport});
      // PDF.js positions spans as percentages of the unrotated viewport.
      // Its default style depends on viewer-only CSS rounding variables.
      // Size the layer explicitly before scaling a measured phone canvas.
      const rotation=viewport.rotation||0,swap=rotation===90||rotation===270;
      state.text.style.width=(swap?viewport.height:viewport.width)+'px';
      state.text.style.height=(swap?viewport.width:viewport.height)+'px';
      const turn={90:'rotate(90deg) translateY(-100%)',180:'rotate(180deg) translate(-100%,-100%)',
        270:'rotate(270deg) translateX(-100%)'}[rotation]||'';
      state.text.style.transform='scale('+cssWidth/viewport.width+','+cssHeight/viewport.height+') '+turn;
      await layer.render();state.done=true;
      if(state.abort.signal.aborted)return;
      search.attach(number);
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
  // A mobile fit must include the whole width of each sheet, even when a
  // landscape chart follows a narrow page. Only portrait margins are cropped.
  function adaptPage(slot){return adapt&&slot&&slot.width<slot.height;}
  // Oversized sheets can require a scale below 10% on a phone.
  function paperFit(slot){return fitReaderScale(slot.width,availableWidth,0);}
  function slotScale(slot){
    if(!contentFit||mode==='manual')return scale;
    const boost=adaptPage(slot)?(slot.boost??1):1;
    return Math.min(8,paperFit(slot)*boost);
  }
  function sizeSlot(slot){
    const factor=slotScale(slot);
    const size=readerPageGeometry(slot.width*factor,slot.height*factor,raster.dpr);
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
    if(!painted&&slots[current-1]?.node.dataset.painted==='true')void firstPaint().catch(onError);
    // Give visible pages priority. Only prefetch when the normal window has room.
    wanted=new Set([current,...rects.map(r=>r.page)]);
    for(const n of retainNearby?[current+1,current-1]:[current-1,current+1]){
      if(wanted.size<READER_MAX_ACTIVE_PAGES&&n>=1&&n<=slots.length)wanted.add(n);
    }
    let budget=raster.maxPixels*READER_MAX_ACTIVE_PAGES;
    if(illustrationBudget&&pages.classList.contains('reflow')){
      budget=(budget-illustrationBudget.detailPixels)/(1+illustrationBudget.fraction);
    }
    const maxPixels=Math.min(raster.maxPixels,Math.floor(budget/wanted.size));
    // Reflow replaces page boxes with variable-height articles. Preserve
    // its original eviction window and scroll anchoring.
    const keepPaper=retainNearby&&!pages.classList.contains('reflow');
    for(const [n,state] of active){
      // Enforce the new budget before allocating. Keep full-density pages
      // that already fit, even if the visible count changes during scrolling.
      if((!wanted.has(n)&&(!keepPaper||!state.done))||state.canvas.width*state.canvas.height>maxPixels||
         (state.maxPixels!==maxPixels&&(!state.done||state.capped)))discard(n);
    }
    if(keepPaper)trimNearby();
    for(const n of wanted)alignSlot(slots[n-1]);
    if(retainNearby){
      // Let the opening canvas paint first. Then overlap the two neighbors
      // so one slow range or text layer cannot block the next visible page.
      let pending=0;
      for(const state of active.values())if(!state.done)pending++;
      for(const n of wanted){
        if(pending>=(painted?2:1))break;
        if(active.has(n)||failed.has(n))continue;
        pending++;
        void render(n,epoch,maxPixels).finally(()=>{if(!closed)schedule();});
      }
      return;
    }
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
    const top=scroller.getBoundingClientRect().top+readingInset();
    const position=anchor?Math.max(0,(top-anchor.getBoundingClientRect().top)/Math.max(1,anchor.getBoundingClientRect().height)):0;
    epoch++;
    if(onPageError)for(const n of failed)slots[n-1].node.replaceChildren();
    failed.clear();for(const n of [...active.keys()])discard(n);
    for(const slot of slots){delete slot.node.dataset.rendered;sizeSlot(slot);}
    if(anchor){scroller.scrollTop+=anchor.getBoundingClientRect().top-top+position*anchor.getBoundingClientRect().height;pinnedPage=current;setCurrent(current);schedule();}
  }
  const modeLabels={auto:'自动缩放',width:'适应宽度',page:'适应页面',manual:'缩放'};
  function nextMode(){
    if(contentFit)return mode==='width'&&contentFit.enabled(availableWidth)?'content':'width';
    return mode==='width'?'page':mode==='page'?'auto':'width';
  }
  function updateMode(){
    const next=nextMode();
    el('fit').dataset.mode=mode;
    const label=next==='content'?contentFit.label:t(modeLabels[next]);
    if(contentFit)el('fit').textContent=label;
    el('fit').title=label;el('fit').setAttribute('aria-label',label);
    el('zoom-label').title=mode==='content'?contentFit.label:t(modeLabels[mode]);
  }
  function zoom(multiplier,number=current){
    // A wider neighbor can expand the scroll area when manual zoom starts.
    const slot=slots[number-1],point=contentFit&&position();
    const minimum=contentFit?Math.min(.1,paperFit(slot)):.1;
    scale=Math.min(8,Math.max(minimum,slotScale(slot)*multiplier));
    mode='manual';adapt=false;updateMode();invalidate();
    if(point)scroller.scrollLeft+=displacement(slots[point.page-1].node,point).dx;
  }
  function fitViewport(force=false){
    if(!reference)return;
    const width=scroller.clientWidth,height=scroller.clientHeight;
    const refit=force||width!==availableWidth;
    if(!refit&&height===availableHeight)return;
    availableWidth=width;availableHeight=height;
    const previous=adapt;
    if(mode==='content'&&refit&&slots.length)reference=slots[current-1];
    adapt=mode==='content'&&contentFit.enabled(width);
    if(contentFit)updateMode();
    const next=readerScale(mode==='content'?'width':mode,reference.width,reference.height,width,height);
    // A mobile refit can resize other sheets even if this one stays at
    // the same scale, e.g. when returning from manual zoom to paper width.
    const unchanged=contentFit?!refit:Math.abs(next-scale)<.0001;
    if(previous===adapt&&unchanged){
      schedule();
      if(!refit)return;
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
  el('previous').onclick=()=>jump(current-1,'turn');el('next').onclick=()=>jump(current+1,'turn');
  el('page-number').onchange=()=>{jump(Number(el('page-number').value));el('page-number').value=String(current);};
  el('page-number').onkeydown=event=>{if(event.key==='Enter'){el('page-number').blur();}};
  el('zoom-out').onclick=()=>zoom(1/1.15);el('zoom-in').onclick=()=>zoom(1.15);
  el('fit').onclick=()=>changeFit(nextMode());
  scroller.addEventListener('scroll',schedule,{passive:true,signal:controller.signal});
  document.addEventListener('keydown',event=>{
    if(onFindChange&&(event.isComposing||event.keyCode===229||search.composing))return;
    if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='f'){event.preventDefault();toggle('palette-panel','palette-toggle',false);toggle('search-panel','search-toggle',true);el('search-input').focus();el('search-input').select();}
    if(event.key==='Escape'&&!event.isComposing){if(!el('search-panel').hidden)el('search-toggle').focus();toggle('palette-panel','palette-toggle',false);endFind();}
  },{signal:controller.signal});
  const ready=(async()=>{
    if(pdf.numPages>READER_MAX_PAGES)throw Error(t('暂不支持超过 20,000 页的 PDF。'));
    let base,openingPage;
    try{
      const page=await pdf.getPage(current);
      base=page.getViewport({scale:1});
      openingPage=page;
    }
    catch(error){
      if(!onPageError)throw error;
      // Even the saved page may be damaged. Give its error UI a slot and
      // let the normal renderer discover the sizes of the readable pages.
      base={width:scroller.clientWidth,height:scroller.clientHeight};
    }
    if(closed)return;
    reference={width:base.width,height:base.height};fitViewport(true);updateMode();
    const fragment=document.createDocumentFragment();
    const template=document.createElement('div');
    template.className='pdf-page';
    sizeSlot({...reference,node:template});
    function createSlot(n){
      const node=template.cloneNode();node.dataset.page=String(n);
      return {node,width:base.width,height:base.height};
    }
    // A page at least as tall as the viewport always fits the normal
    // three-canvas budget. Start PDF.js before laying out the other pages.
    // update() still aligns the canvas and handles scroll or resize.
    // Content fit measures margins and adjusts the scroll position after layout.
    if(!contentFit&&openingPage&&availableHeight>0&&base.height*scale>=availableHeight){
      slots[current-1]=createSlot(current);
      rendering=true;
      void render(current,epoch,raster.maxPixels,openingPage).finally(()=>{rendering=false;schedule();});
    }else canvasCache?.close();
    for(let n=1;n<=pdf.numPages;n++)fragment.append((slots[n-1]??=createSlot(n)).node);
    pages.append(fragment);el('total').textContent='/ '+pdf.numPages;
    for(const id of ['page-number','zoom-in','zoom-out','fit','search-toggle'])el(id).disabled=false;
    jump(current,'initial');
    observer=new ResizeObserver(()=>{if(mode!=='manual')fitViewport();else schedule();});observer.observe(scroller);stopResolution=watchReaderResolution({changed:resolutionChanged});
    resolutionChanged(globalThis.devicePixelRatio||1);
    void update();
    // A recoverable error on the opening page must not prevent the user
    // from navigating to a readable chapter via the outline.
    if(onPageError)loadOutline();
  })();
  function loadOutline(){
    void resolveOutline(pdf).then(outline=>{if(!closed&&outline.length){outlineTree=createReaderOutline(el('outline-items'),outline,{jump,translate:t});el('outline-toggle').disabled=false;setCurrent(current);}}).catch(()=>{});
  }
  return {ready,attachHighlights,observeHighlights,isPageActive:n=>active.has(n),jump,setTargetLanguage,zoom,scrub,endScrub,
    chapterAt:n=>outlineTree?.titleAt(n),get returnPage(){return positions.at(-1)?.page;},
    findNext:search.move,showFindResults,endFind,fitWidth:()=>changeFit('width'),close(){
    closed=true;positions.length=0;back.disabled=true;epoch++;controller.abort();observer?.disconnect();stopResolution?.();
    for(const n of [...active.keys()])discard(n);
    pages.replaceChildren();
  }};
}
