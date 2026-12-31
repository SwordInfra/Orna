import {t} from '../i18n.mjs';
import {searchPattern,searchPage,scanDocument} from './search.mjs';

export function installReaderSearch({document,pdf,scroller,signal,jump,active,onSearchHit,onSearchEnd,onFindChange,collapse}){
  const el=id=>document.getElementById('search-'+id);
  const input=el('input'),counter=el('count');
  const {CSS,Highlight}=document.defaultView??{};
  const registry=CSS?.highlights;
  const supported=registry?.set&&registry.delete&&Highlight?.prototype.add&&Highlight.prototype.clear&&Highlight.prototype.delete;
  const all=supported?new Highlight():null;
  const current=all?new Highlight():null;
  if(current)current.priority=1;
  // Only keep counts across the document. Live ranges belong to a rendered
  // TextLayer and must not outlive its text nodes after a zoom or eviction.
  const pages=new Map(),ranges=new Map();
  let timer,request,query,pattern,total=0,index=-1,selected,pendingScroll=false,autoSelect=true;
  let pendingMove=0,composing=false;
  function publish(){
    onFindChange?.({query:query??'',index,total,busy:counter.getAttribute('aria-busy')==='true'});
  }
  function getLayer(n){
    const state=active.get(n);
    return state?.done?state.layer:null;
  }
  function detach(n){
    for(const range of ranges.get(n)??[])all?.delete(range);
    ranges.delete(n);
    if(selected===n)current?.clear();
  }
  function showCurrent(){
    current?.clear();
    const range=ranges.get(selected)?.[index-pages.get(selected).first];
    if(!range)return;
    current?.add(range);
    if(!pendingScroll)return;
    pendingScroll=false;
    const viewport=scroller.getBoundingClientRect();
    let top=Math.max(viewport.top,document.getElementById('toolbar').getBoundingClientRect().bottom);
    const dock=onFindChange&&document.getElementById('navigation')?.getBoundingClientRect();
    const bottom=Math.min(viewport.top+scroller.clientHeight,dock?.height?dock.top:Infinity);
    const right=viewport.left+scroller.clientWidth;
    let box=range.getBoundingClientRect();
    if(box.width>scroller.clientWidth||box.height>bottom-top)box=range.getClientRects()[0];
    if(!box)return;
    const panel=el('panel');
    if(!panel.hidden){
      const bar=panel.getBoundingClientRect();
      if(box.right>bar.left&&box.left<bar.right&&bar.bottom<bottom-box.height)top=Math.max(top,bar.bottom);
    }
    if(box.top<top)scroller.scrollTop+=box.top-top-8;
    else if(box.bottom>bottom)scroller.scrollTop+=box.top-top-Math.max(0,(bottom-top-box.height)/2);
    if(box.left<viewport.left||box.right>right){
      scroller.scrollLeft+=box.left-viewport.left-Math.max(0,(scroller.clientWidth-box.width)/2);
    }
  }
  function attach(n,hits){
    if(!pages.has(n))return;
    const layer=getLayer(n);
    if(!layer)return;
    hits??=searchPage(layer.textContentItemsStr,pattern).hits;
    const list=hits.map(hit=>{
      const start=layer.textDivs[hit.startItem]?.firstChild;
      const end=layer.textDivs[hit.endItem]?.firstChild;
      if(!start||!end)return; // PDF.js can truncate a pathological text layer.
      const range=document.createRange();
      range.setStart(start,hit.startOffset);
      range.setEnd(end,hit.endOffset);
      all?.add(range);
      return range;
    });
    ranges.set(n,list);
    if(n===selected)showCurrent();
  }
  function updateCount(){
    counter.textContent=index<0?String(total):(index+1)+' / '+total;
    el('caption').hidden=false;
    el('prev').disabled=el('next').disabled=false;
    publish();
  }
  function select(n,i,excerpt=false){
    pendingMove=0;
    if(onFindChange)input.blur();
    if(excerpt||onFindChange)collapse?.();
    index=i;selected=n;pendingScroll=true;
    updateCount();
    jump(n);
    showCurrent();
  }
  function move(delta){
    if(!total||signal.aborted||(delta!==1&&delta!==-1))return;
    const next=index<0?(delta>0?0:total-1):(index+delta+total)%total;
    for(const [n,{first,count}] of pages){
      if(next<first+count){select(n,next);return;}
    }
  }
  function reset(){
    clearTimeout(timer);request?.abort();request=query=pattern=null;
    autoSelect=true;pendingMove=0;
    if(!input.value.trim())onSearchEnd?.();
    pages.clear();ranges.clear();total=0;index=-1;selected=null;pendingScroll=false;
    all?.clear();current?.clear();
    if(all){registry.delete('orna-search');registry.delete('orna-search-current');}
    el('clear').hidden=!input.value;
    el('caption').hidden=true;el('prev').disabled=el('next').disabled=true;
    counter.setAttribute('aria-busy','false');
    counter.textContent='';
    onSearchHit?.(null);
    publish();
  }
  function clear(){composing=false;input.value='';reset();}
  // The touch reader stores this callback with each short excerpt. Keep only
  // its page and ordinal, never the page text or the full list of hits.
  function excerptAction(signal,n,i){
    return ()=>{if(!signal.aborted)select(n,i,true);};
  }
  async function search(){
    query=input.value;
    request=new AbortController();
    const {signal}=request;
    counter.setAttribute('aria-busy','true');
    publish();
    if(all){
      registry.set('orna-search',all);
      registry.set('orna-search-current',current);
    }
    try{
      pattern=searchPattern(query);
      if(!pattern)return;
      await scanDocument(pdf,pattern,{signal,getLayer,isActive:n=>active.has(n),onMatches(n,{text,hits}){
        const first=total;
        pages.set(n,{first,count:hits.length});
        total+=hits.length;
        attach(n,hits);
        // Touch clients show excerpts first. Typing must never move the
        // current page or replace saved progress before selecting a result.
        if(onSearchHit){
          hits.forEach(({offset,length},i)=>onSearchHit(n,text,offset,length,excerptAction(signal,n,first+i)));
        }
        const immediate=!onSearchHit&&!onFindChange&&autoSelect;
        if(!first&&(immediate||pendingMove===1))select(n,0);
        else updateCount();
      }});
      if(signal.aborted)return;
      if(!total)counter.textContent=t('未找到匹配项');
      counter.setAttribute('aria-busy','false');
      if(total&&pendingMove===-1)move(-1);
      else publish();
    }catch{
      if(!signal.aborted){reset();counter.textContent=t('搜索失败，请重试。');}
    }
  }
  function submit(delta){
    if(composing)return;
    // A hardware Enter can beat both the debounce and the first result.
    // Forward search can start at the first hit. Reverse needs the last.
    if(input.value!==query){
      reset();
      if(!input.value.trim())return;
      if(onFindChange)pendingMove=delta;
      void search();
    }else if(total)move(delta);
    else if(onFindChange)pendingMove=delta;
  }
  el('panel').addEventListener('submit',event=>{event.preventDefault();submit(1);},{signal});
  el('prev').addEventListener('click',()=>move(-1),{signal});
  function queue(event){
    reset();
    if(!composing&&!event.isComposing&&input.value.trim())timer=setTimeout(search,220);
  }
  input.addEventListener('input',queue,{signal});
  if(onFindChange)input.addEventListener('compositionstart',()=>{composing=true;reset();},{signal});
  input.addEventListener('compositionend',event=>{composing=false;queue(event);},{signal});
  el('clear').addEventListener('click',()=>{clear();input.focus();},{signal});
  input.addEventListener('keydown',event=>{
    if(event.key!=='Enter'||event.isComposing||composing||(onFindChange&&event.keyCode===229))return;
    event.preventDefault();submit(event.shiftKey?-1:1);
  },{signal});
  signal.addEventListener('abort',clear,{once:true});
  // A late first match or text layer must not undo a newer navigation.
  return {attach,detach,clear,move,get hasSelection(){return index>=0;},get composing(){return composing;},
    cancelNavigation(){pendingScroll=false;autoSelect=false;pendingMove=0;}};
}
