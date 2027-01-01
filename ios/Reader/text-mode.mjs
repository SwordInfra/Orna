import {figureViewer,flowArticle} from './flow-article.mjs';
import {reflowPage} from './reflow.mjs';

// Use the original PDF slots for both layouts. The renderer owns their
// lifetime, page numbering, navigation and the bounded set of live pages.
export function textMode({pdf,signal,changed,locale}){
  const viewer=figureViewer(locale,signal);
  const pages=document.getElementById('pages'),scroller=document.getElementById('scroller');
  const current=()=>pages.children[Number(document.getElementById('slider').value)-1];
  const active=new Map();
  let enabled=false,anchor;
  const cancelRestore=()=>{anchor=null;};
  for(const type of ['pointerdown','wheel','keydown'])
    document.addEventListener(type,cancelRestore,{signal,passive:true});

  // A neighboring page can change height above the viewport. Keep the same
  // place in the visible page even when no new navigation event was fired.
  function adjust(change,keepBlock=false){
    const node=current();
    if(!node)return;
    const before=node.getBoundingClientRect();
    const top=scroller.getBoundingClientRect().top;
    // Pictures have a fixed aspect ratio. The portion above the same sentence
    // therefore changes disproportionately when the font size changes.
    const article=keepBlock&&active.get(node)?.article;
    const block=article&&top>before.top&&Array.from(article.children).find(el=>el.getBoundingClientRect().bottom>top);
    const start=block?block.getBoundingClientRect():before;
    const fraction=Math.max(0,Math.min(1,(top-start.top)/Math.max(1,start.height)));
    change();
    const after=node.getBoundingClientRect();
    const end=block?block.getBoundingClientRect():after;
    scroller.scrollTop+=end.top-start.top+(end.height-start.height)*fraction;
    // PDF.js can resize or evict a wider neighbor while a scan is visible.
    // Keep the current page centered without undoing an intentional pan.
    if(node.classList.contains('flowing')||after.width!==before.width)
      scroller.scrollLeft=(scroller.scrollWidth-scroller.clientWidth)/2;
    else scroller.scrollLeft+=after.left-before.left;
  }

  // A viewport-sized CSS width would rewrap the preceding pages before
  // ResizeObserver can read the old position. Commit width inside adjust.
  const syncWidth=()=>{
    const width=Math.min(innerWidth,scroller.clientWidth);
    if(width>0&&pages.style.getPropertyValue('--reading-width')!==width+'px'){
      adjust(()=>pages.style.setProperty('--reading-width',width+'px'),true);
    }
  };
  const sizeObserver=new ResizeObserver(syncWidth);

  async function attach(node){
    if(active.has(node)||!node.dataset.rendered)return;
    const state={};
    active.set(node,state);
    try{
      const page=await pdf.getPage(Number(node.dataset.page));
      if(active.get(node)!==state)return;
      const {items}=await page.getTextContent();
      if(active.get(node)!==state)return;
      reflowPage(items,page.getViewport({scale:1}),state);
      if(state.blocks?.length){
        const article=flowArticle(node,page,state,viewer);
        state.article=article;
        adjust(()=>{node.append(article);node.classList.add('flowing');});
      }else state.unsupported=true;
    }catch{
      if(active.get(node)!==state)return;
      state.reason='error';
      state.unsupported=true;
    }
    // A short PDF placeholder can clamp the requested offset before a long
    // article has been rebuilt. Reapply it once, unless the user moved on.
    if(anchor?.node===node){
      const {align}=anchor;
      cancelRestore();
      if(state.article)align();
    }
    if(node===current())changed();
  }

  function detach(node){
    const state=active.get(node);
    if(!state)return;
    active.delete(node);
    if(state.article){
      viewer?.hide(state.article);
      for(const canvas of state.article.querySelectorAll('canvas'))canvas.width=canvas.height=0;
      state.article.remove();
    }
    node.classList.remove('flowing');
  }

  const observer=new MutationObserver(records=>{
    if(!enabled)return;
    for(const {target} of records){
      if(target.dataset.rendered)void attach(target);
      else if(active.has(target))adjust(()=>detach(target));
    }
  });
  function stop(){
    cancelRestore();
    enabled=false;
    observer.disconnect();
    sizeObserver.disconnect();
    adjust(()=>{
      pages.classList.remove('reflow');
      for(const node of active.keys())detach(node);
    });
    active.clear();
  }
  signal.addEventListener('abort',stop,{once:true});
  return {
    cancelRestore,
    restore(node,align){
      this.set(true);
      if(!active.get(node)?.article)anchor={node,align};
    },
    get enabled(){return enabled;},
    get reason(){return enabled?active.get(current())?.reason:null;},
    retry(){
      const node=current();
      if(!enabled||active.get(node)?.reason!=='error')return;
      active.delete(node);
      void attach(node);
      changed();
    },
    get unsupported(){return enabled&&active.get(current())?.unsupported===true;},
    get visible(){return enabled&&!!active.get(current())?.article;},
    resize(value){adjust(()=>pages.style.setProperty('--reading-size',value+'px'),true);},
    set(value){
      if(value===enabled)return;
      if(!value)stop();
      else{
        enabled=true;
        adjust(()=>pages.classList.add('reflow'));
        syncWidth();
        sizeObserver.observe(scroller);
        observer.observe(pages,{subtree:true,attributes:true,attributeFilter:['data-rendered']});
        for(const node of pages.querySelectorAll('[data-rendered]'))void attach(node);
      }
      changed();
    }
  };
}
