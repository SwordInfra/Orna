// Keep the thumb independent of the committed PDF page. Reflow, pinch and the
// native close handler must never observe intermediate drag destinations.
export function installDock({view,total,locale,signal}){
  const el=id=>document.getElementById(id);
  const nav=el('navigation'),slider=el('slider'),rail=el('rail'),scrubber=el('scrubber');
  const chapter=el('dock-chapter'),outline=el('outline-toggle'),tip=el('scrub-tip');
  const number=el('page-number'),back=el('reading-back'),grip=el('dock-close');
  const [contents,search,marks,appearance,hide,returnTo]=({
    'zh-CN':['目录','查找','高亮','外观','收起工具栏',n=>'回到第 '+n+' 页'],
    'zh-TW':['目錄','查找','螢光標記','外觀','收起工具列',n=>'回到第 '+n+' 頁'],
    en:['Contents','Search','Highlights','Appearance','Hide toolbar',n=>'Back to page '+n],
    ja:['目次','検索','ハイライト','表示','ツールバーを閉じる',n=>n+' ページに戻る']
  })[locale];
  [...el('dock-actions').children].forEach((button,i)=>{
    button.lastElementChild.textContent=[contents,search,marks,appearance][i];
  });
  grip.setAttribute('aria-label',hide);
  chapter.onclick=()=>outline.click();
  grip.onclick=()=>document.body.classList.add('quiet');
  let start;
  grip.onpointerdown=e=>{start=e.clientY;grip.setPointerCapture(e.pointerId);};
  grip.onpointerup=e=>{if(e.clientY-start>25)grip.click();};
  let current=Number(slider.value),pointer=null,target;
  // The shared Reader owns the history stack. Only label an immediate jump
  // with a known source; a prior search series can span several pages.
  const returnLabel=back.getAttribute('aria-label');
  function beforeJump(kind){
    if(kind==='turn')return;
    back.querySelector('span').textContent=['scrub','destination','highlight'].includes(kind)
      ?returnTo(current):returnLabel;
  }
  // Index the existing outline once, including collapsed subchapters. A drag
  // should neither request PDF data nor select or expand a chapter.
  const titles=[];
  function indexOutline(){
    const depths=[];
    for(const link of el('outline-items').querySelectorAll('[data-destination]')){
      const page=Number(link.dataset.destination);
      const depth=Number(link.parentElement.style.getPropertyValue('--depth'));
      if(depth<(depths[page]??0))continue;
      depths[page]=depth;
      titles[page]=link.textContent;
    }
    for(let page=2;page<=total;page++)titles[page]??=titles[page-1];
  }
  function percent(page){
    const rounded=Math.round(page*1000/total)/10;
    return (page===total?100:Math.min(99.9,Math.max(0.1,rounded)))+'%';
  }
  function display(page){
    const value=percent(page);
    const title=titles[page]||(outline.disabled?el('reader-title').textContent:contents);
    chapter.firstElementChild.textContent=title;
    chapter.disabled=outline.disabled;
    el('dock-percent').textContent=value;
    rail.style.setProperty('--position',(page-1)/Math.max(1,total-1)*100+'%');
    if(pointer===null)return;
    el('target-number').textContent=String(page);
    tip.firstElementChild.textContent=title;
    tip.querySelector('b').textContent=String(page);
    tip.querySelector('em').textContent=value;
    el('ruler').style.backgroundPosition='calc(50% - '+(page%5)*8+'px) bottom';
  }
  function update(page){
    current=page;
    slider.value=String(page);
    number.style.width=Math.max(18,4+String(page).length*11)+'px';
    el('reading-pages').textContent=page+' / '+total;
    el('reading-percent').textContent=percent(page);
    if(pointer===null)display(page);
  }
  // Outline loading finishes asynchronously, sometimes after first paint.
  if(!outline.disabled)indexOutline();
  else{
    const observer=new MutationObserver(()=>{
      if(outline.disabled)return;
      observer.disconnect();
      indexOutline();
      display(target??current);
    });
    observer.observe(outline,{attributes:true,attributeFilter:['disabled']});
    signal.addEventListener('abort',()=>observer.disconnect(),{once:true});
  }
  tip.querySelector('span').textContent=' / '+total;
  slider.disabled=total===1;
  update(current);

  function move(e){
    if(pointer!==e.pointerId)return;
    const {left,width}=rail.getBoundingClientRect();
    if(!width)return;
    const fraction=Math.max(0,Math.min(1,(e.clientX-left)/width));
    const next=1+Math.round(fraction*(total-1));
    if(next!==target){target=next;display(next);}
  }
  function finish(commit){
    if(pointer===null)return;
    const destination=target;
    pointer=null;target=undefined;
    nav.classList.remove('scrubbing');
    if(commit&&destination&&destination!==current){
      view.scrub(destination);
      view.endScrub();
    }
    update(current);
  }
  scrubber.onpointerdown=e=>{
    if(!e.isPrimary||e.button!==0||pointer!==null||slider.disabled)return;
    e.preventDefault();
    pointer=e.pointerId;
    scrubber.setPointerCapture(pointer);
    nav.classList.add('scrubbing');
    move(e);
  };
  scrubber.onpointermove=move;
  scrubber.onpointerup=e=>{if(pointer===e.pointerId){move(e);finish(true);}};
  scrubber.onpointercancel=scrubber.onlostpointercapture=e=>{if(pointer===e.pointerId)finish(false);};
  window.addEventListener('blur',()=>finish(false),{signal});
  window.addEventListener('resize',()=>finish(false),{signal});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)finish(false);},{signal});
  // Retain native range semantics for VoiceOver and hardware keyboards.
  slider.oninput=()=>view.scrub(Number(slider.value));
  slider.onchange=slider.onpointerup=slider.onpointercancel=slider.onblur=view.endScrub;
  return {update,beforeJump};
}
