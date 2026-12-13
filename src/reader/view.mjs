import {READER_PALETTES,normalizePalette,visiblePage,resolveOutline,fitReaderScale} from './model.mjs';
import {renderReaderPage} from './render.mjs';
import {t} from '../i18n.mjs';
import {readerInitialObservation} from './observations.mjs';
import {installToolbarOverlay} from './toolbar.mjs';

const labels={original:'原色',warm:'米色',green:'护眼',night:'夜间'};
export function installReaderView({pdf,source,title,TextLayer,initialPalette='original',initialPage,savePalette=()=>{},onPage=()=>{},onError=()=>{}}){
  const el=id=>document.getElementById(id);
  const root=document.documentElement, scroller=el('scroller'), pages=el('pages');
  const controller=new AbortController();
  const initial=readerInitialObservation(source,pdf.numPages,initialPage);
  let palette=normalizePalette(initialPalette),scale=1,current=initial.page,fit=true,fitAvailable=0,observeInitial=initial.observe;
  let epoch=0,searchEpoch=0,searchQuery='',matches=[],matchIndex=-1,scheduled=false;
  let observer,rendering=false,closed=false;
  const failed=new Set();
  const slots=[],active=new Map(),sections=[];
  const palettePanel=el('palette-panel');
  const toolbar=installToolbarOverlay(document,controller.signal);
  function toggle(id,button,open){
    el(id).hidden=!open;el(button).setAttribute('aria-expanded',String(open));
    if(id!=='outline'){if(open)toolbar.show();else toolbar.release();}
  }
  function applyPalette(value,store){
    palette=normalizePalette(value);root.dataset.palette=palette;
    for(const [key,color] of Object.entries(READER_PALETTES[palette]))root.style.setProperty('--'+key,color);
    for(const button of palettePanel.querySelectorAll('button'))button.setAttribute('aria-pressed',String(button.dataset.palette===palette));
    if(store){Promise.resolve(savePalette(palette)).catch(()=>{});invalidate();}
  }
  for(const [key,colors] of Object.entries(READER_PALETTES)){
    const button=document.createElement('button'),swatch=document.createElement('span');
    button.type='button';button.dataset.palette=key;swatch.className='swatch';swatch.style.background=colors.paper;
    button.append(swatch,t(labels[key]));button.onclick=()=>{applyPalette(key,true);toggle('palette-panel','palette-toggle',false);el('palette-toggle').focus();};
    palettePanel.append(button);
  }
  applyPalette(palette,false);
  el('document-title').textContent=title;document.title=title;
  el('palette-toggle').onclick=()=>{toggle('search-panel','search-toggle',false);toggle('palette-panel','palette-toggle',palettePanel.hidden);};
  el('search-toggle').onclick=()=>{toggle('palette-panel','palette-toggle',false);toggle('search-panel','search-toggle',el('search-panel').hidden);if(!el('search-panel').hidden)el('search-input').focus();};
  el('outline-toggle').onclick=()=>{toggle('outline','outline-toggle',el('outline').hidden);if(fit)fitWidth();};
  function setCurrent(number,notify=true){
    const changed=current!==number;current=number;
    if(document.activeElement!==el('page-number'))el('page-number').value=String(number);
    el('previous').disabled=number<=1;el('next').disabled=number>=pdf.numPages;
    let selected=null;
    for(const item of sections)if(item.page<=number&&(!selected||item.page>=selected.page))selected=item;
    for(const item of sections)item.button.setAttribute('aria-current',String(item===selected));
    el('zoom-label').textContent=Math.round((slots[number-1]?scaleFor(slots[number-1]):scale)*100)+'%';
    if(changed&&notify){observeInitial=false;onPage(number);}
  }
  function jump(number){
    if(!Number.isSafeInteger(number)||number<1||number>slots.length)return;
    slots[number-1].node.scrollIntoView({block:'start',inline:'nearest',behavior:'instant'});
    setCurrent(number);el('page-number').value=String(number);schedule();
  }
  function discard(number){
    const state=active.get(number);if(!state)return;
    state.abort.abort();state.layer?.cancel();state.canvas.width=0;state.canvas.height=0;
    state.canvas.remove();state.text.remove();active.delete(number);delete slots[number-1].node.dataset.rendered;
    // Pending renders are cancelled; never call cleanup while a render owns the page.
    if(state.done)state.page?.cleanup();
  }
  function markText(){
    for(const slot of active.values())for(const span of slot.text.querySelectorAll('span')){
      const text=span.textContent??'';
      span.classList.toggle('match',!!searchQuery&&text.toLocaleLowerCase().includes(searchQuery));
    }
  }
  async function render(number,version){
    if(closed||version!==epoch||active.has(number)||failed.has(number))return;
    const slot=slots[number-1],state={abort:new AbortController(),canvas:document.createElement('canvas'),text:document.createElement('div')};
    state.text.className='textLayer';
    active.set(number,state);slot.node.append(state.canvas,state.text);
    try{
      const page=state.page=await pdf.getPage(number);
      if(state.abort.signal.aborted)return;
      const base=page.getViewport({scale:1});slot.width=base.width;slot.height=base.height;
      sizeSlot(slot);
      const colors=READER_PALETTES[palette];
      const {viewport}=await renderReaderPage(page,state.canvas,{scale:scaleFor(slot),dpr:Math.min(devicePixelRatio||1,2),maxPixels:4000000,signal:state.abort.signal,
        pageColors:palette==='original'?undefined:{background:colors.paper,foreground:colors.ink}});
      if(state.abort.signal.aborted||version!==epoch)return;
      state.text.style.setProperty('--total-scale-factor',String(viewport.scale));
      const layer=state.layer=new TextLayer({textContentSource:page.streamTextContent(),container:state.text,viewport});
      await layer.render();state.done=true;markText();
      if(state.abort.signal.aborted)return;
      slot.node.dataset.rendered='true';
      if(observeInitial&&number===current&&number===initial.page){observeInitial=false;onPage(number);}
    }catch(error){if(!state.abort.signal.aborted&&!closed){failed.add(number);onError(error);}}
    finally{
      if(state.abort.signal.aborted){state.page?.cleanup();}
      if(!state.done&&active.get(number)===state){discard(number);}
    }
  }
  function scaleFor(slot){return fit?fitReaderScale(slot.width,fitAvailable):scale;}
  function sizeSlot(slot){const factor=scaleFor(slot);slot.node.style.width=slot.width*factor+'px';slot.node.style.height=slot.height*factor+'px';}
  function schedule(){
    if(scheduled||closed)return;scheduled=true;
    requestAnimationFrame(()=>{scheduled=false;void update();});
  }
  async function update(){
    if(closed||!slots.length)return;
    const bounds=scroller.getBoundingClientRect();
    const rects=slots.map((s,i)=>({page:i+1,top:s.node.getBoundingClientRect().top,bottom:s.node.getBoundingClientRect().bottom}));
    const number=visiblePage(rects,bounds.top,bounds.bottom);
    if(number)setCurrent(number);
    const wanted=new Set([current,current-1,current+1,current-2,current+2].filter(n=>n>=1&&n<=slots.length));
    for(const n of [...active.keys()])if(!wanted.has(n))discard(n);
    if(rendering)return;rendering=true;const version=epoch;
    try{for(const n of wanted){if(version!==epoch||closed||Math.abs(n-current)>2)break;await render(n,version);}}
    finally{rendering=false;if(!closed&&slots.length&&[current,current-1,current+1].some(n=>n>=1&&n<=slots.length&&!active.has(n)&&!failed.has(n)))schedule();}
  }
  function invalidate(){
    const anchor=slots[current-1]?.node;
    const position=anchor?Math.max(0,(scroller.getBoundingClientRect().top-anchor.getBoundingClientRect().top)/Math.max(1,anchor.offsetHeight)):0;
    epoch++;failed.clear();for(const n of [...active.keys()])discard(n);
    for(const slot of slots){delete slot.node.dataset.rendered;sizeSlot(slot);}
    if(anchor){scroller.scrollTop+=anchor.getBoundingClientRect().top-scroller.getBoundingClientRect().top+position*anchor.offsetHeight;setCurrent(current,false);schedule();}
  }
  function zoom(multiplier){const base=slots[current-1]?scaleFor(slots[current-1]):scale;fit=false;scale=Math.min(8,Math.max(.1,base*multiplier));invalidate();}
  function fitWidth(){
    const next=scroller.clientWidth;if(fit&&next===fitAvailable)return;
    fit=true;fitAvailable=next;if(slots.length)invalidate();
  }
  el('previous').onclick=()=>jump(current-1);el('next').onclick=()=>jump(current+1);
  el('page-number').onchange=()=>{jump(Number(el('page-number').value));el('page-number').value=String(current);};
  el('page-number').onkeydown=event=>{if(event.key==='Enter'){el('page-number').blur();}};
  el('zoom-out').onclick=()=>zoom(1/1.15);el('zoom-in').onclick=()=>zoom(1.15);el('fit').onclick=fitWidth;
  scroller.addEventListener('scroll',schedule,{passive:true,signal:controller.signal});
  document.addEventListener('keydown',event=>{
    if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='f'){event.preventDefault();toggle('palette-panel','palette-toggle',false);toggle('search-panel','search-toggle',true);el('search-input').focus();}
    if(event.key==='Escape'){toggle('palette-panel','palette-toggle',false);toggle('search-panel','search-toggle',false);}
  },{signal:controller.signal});
  function showMatch(delta){
    if(!matches.length)return;
    matchIndex=(matchIndex+delta+matches.length)%matches.length;
    el('search-count').textContent=(matchIndex+1)+' / '+matches.length;
    jump(matches[matchIndex]);markText();
  }
  async function search(value){
    const query=value.trim().toLocaleLowerCase(),version=++searchEpoch;searchQuery=query;
    matches=[];matchIndex=-1;el('search-count').textContent=query?'…':'';
    markText();if(!query)return;
    try{
      for(let n=1;n<=pdf.numPages;n++){
        if(closed||version!==searchEpoch)return;
        const page=await pdf.getPage(n),content=await page.getTextContent();
        if(closed||version!==searchEpoch)return;
        if(content.items.map(x=>x.str??'').join(' ').toLocaleLowerCase().includes(query))matches.push(n);
        if(!active.has(n))page.cleanup();
      }
      if(version!==searchEpoch||closed)return;
      if(matches.length)showMatch(1);else el('search-count').textContent='0';
    }catch(error){if(!closed&&version===searchEpoch)onError(error);}
  }
  el('search-panel').onsubmit=event=>{
    event.preventDefault();const value=el('search-input').value;
    if(value.trim().toLocaleLowerCase()===searchQuery&&matches.length)showMatch(1);
    else void search(value);
  };
  el('search-prev').onclick=()=>showMatch(-1);
  function addOutline(items,parent){
    for(const item of items){
      const li=document.createElement('li'),heading=document.createElement(item.page?'button':'span');
      heading.textContent=item.title;li.append(heading);parent.append(li);
      if(item.page){heading.onclick=()=>jump(item.page);sections.push({page:item.page,button:heading});}
      else heading.className='heading';
      if(item.children.length){const children=document.createElement('ul');li.append(children);addOutline(item.children,children);}
    }
  }
  const ready=(async()=>{
    if(pdf.numPages>20000)throw Error(t('暂不支持超过 20,000 页的 PDF。'));
    const base=(await pdf.getPage(current)).getViewport({scale:1});
    if(closed)return;
    fitAvailable=scroller.clientWidth;
    const fragment=document.createDocumentFragment();
    for(let n=1;n<=pdf.numPages;n++){
      const node=document.createElement('div');node.className='pdf-page';node.dataset.page=String(n);
      const slot={node,width:base.width,height:base.height};slots.push(slot);sizeSlot(slot);fragment.append(node);
    }
    pages.append(fragment);el('total').textContent='/ '+pdf.numPages;
    for(const id of ['page-number','zoom-in','zoom-out','fit','search-toggle'])el(id).disabled=false;
    el('status').hidden=true;setCurrent(current,false);jump(current);
    observer=new ResizeObserver(()=>{if(fit)fitWidth();else schedule();});observer.observe(scroller);
    try{const outline=await resolveOutline(pdf);if(!closed&&outline.length){addOutline(outline,el('outline-items'));el('outline-toggle').disabled=false;setCurrent(current,false);}}
    catch{/* A malformed outline must not block document reading. */}
    schedule();
  })();
  return {ready,close(){closed=true;epoch++;searchEpoch++;controller.abort();observer?.disconnect();for(const n of [...active.keys()])discard(n);pages.replaceChildren();}};
}
