// Read-only PDF decorations and a document-scoped, lazy excerpts list.
// All geometry comes from the shared projection, never from page screenshots.
const labels={
  'zh-CN':{
    count:n=>'共 '+n+' 处',page:n=>'第 '+n+' 页',jump:'查看原文',
    loading:'正在同步…',ready:'已同步',empty:'暂无高亮',error:'高亮暂不可用',
    noItems:'本书还没有已同步的高亮。',unavailable:'未能读取本书的高亮，请重新打开文档。'
  },
  'zh-TW':{
    count:n=>'共 '+n+' 處',page:n=>'第 '+n+' 頁',jump:'檢視原文',
    loading:'正在同步…',ready:'已同步',empty:'暫無螢光標記',error:'螢光標記暫時無法使用',
    noItems:'本書還沒有已同步的螢光標記。',unavailable:'無法讀取螢光標記，請重新開啟文件。'
  },
  en:{
    count:n=>n+(n===1?' highlight':' highlights'),page:n=>'Page '+n,jump:'View passage',
    loading:'Syncing…',ready:'Synced',empty:'No highlights',error:'Highlights unavailable',
    noItems:'No highlights have synced for this book yet.',unavailable:'Reopen the document to try loading highlights again.'
  },
  ja:{
    count:n=>'全 '+n+' 件',page:n=>n+' ページ',jump:'原文を表示',
    loading:'同期中…',ready:'同期済み',empty:'ハイライトなし',error:'ハイライトを表示できません',
    noItems:'この本には同期済みのハイライトがありません。',unavailable:'文書を開き直してください。'
  }
};

export function installMarks({document,view,highlights,signal,locale,close,wide}){
  const win=document.defaultView,el=id=>document.getElementById(id),label=labels[locale]??labels.en;
  const scroller=el('scroller'),list=el('marks-list'),pages=new Map(),buttons=new Map();
  let visible=false,current,selected,pending,pulse,timer,frame,releaseList,drawn;

  function flash(){
    for(const {layer} of pages.values())for(const node of layer.children){
      if(node.dataset.id===pulse)node.dataset.current='true';
      else delete node.dataset.current;
    }
  }

  // Jump first, then wait for the correct slot's live viewport. A recycled
  // page cannot steal focus from a newer selection while its render settles.
  function reveal(){
    const page=pages.get(pending?.page);
    if(!page)return;
    win.cancelAnimationFrame(frame);
    frame=win.requestAnimationFrame(()=>{
      if(!pending||signal.aborted||pages.get(pending.page)!==page)return;
      const {id,page:number}=pending;
      pending=null;
      const box=highlights.index?.locate(id,{page:number,viewport:page.viewport})?.box;
      if(!box)return;
      const bounds=scroller.getBoundingClientRect(),slot=page.node.getBoundingClientRect();
      const top=Math.max(bounds.top,el('toolbar').getBoundingClientRect().bottom);
      const bottom=Math.min(bounds.bottom,el('navigation').getBoundingClientRect().top||bounds.bottom);
      const x=slot.left+slot.width*box.left/100,y=slot.height*box.top/100;
      const width=slot.width*box.width/100,height=slot.height*box.height/100;
      // Near the bottom of a long page keep that page dominant. Centering
      // its last line could otherwise switch the reader to the next page.
      const available=Math.max(0,bottom-top);
      const offset=Math.max(0,y-Math.max(0,available-height)*.4);
      scroller.scrollTop+=slot.top-top+Math.min(offset,Math.max(0,slot.height-available));
      if(x<bounds.left||x+width>bounds.right){
        scroller.scrollLeft+=x-bounds.left-Math.max(0,(bounds.width-width)/2);
      }
      pulse=id;
      flash();
      win.clearTimeout(timer);
      timer=win.setTimeout(()=>{pulse=null;flash();},1200);
    });
  }

  // Manual navigation outranks a jump waiting on a slow PDF.js render.
  for(const event of ['pointerdown','wheel','keydown']){
    scroller.addEventListener(event,()=>{pending=null;},{passive:true,signal});
  }

  function draw(number,page){
    const fragment=document.createDocumentFragment();
    for(const {id,color,box} of highlights.index?.boxes(number,page.viewport)??[]){
      const rect=document.createElement('span');
      rect.className='highlight-rect';
      rect.dataset.id=id;
      rect.dataset.color=String(color);
      if(pulse===id)rect.dataset.current='true';
      for(const [key,value] of Object.entries(box))rect.style[key]=value+'%';
      fragment.append(rect);
    }
    page.layer.replaceChildren(fragment);
    if(pending?.page===number)reveal();
  }
  function attach(number,{node,text,viewport},pageSignal){
    if(signal.aborted||pageSignal.aborted)return;
    const layer=document.createElement('div');
    layer.className='highlight-layer';
    layer.setAttribute('aria-hidden','true');
    node.insertBefore(layer,text);
    const page={node,layer,viewport};
    pages.set(number,page);
    pageSignal.addEventListener('abort',()=>{
      if(pages.get(number)===page)pages.delete(number);
      layer.remove();
    },{once:true});
    draw(number,page);
  }

  function pageChanged(number){
    current=number;
    if(pending&&pending.page!==number)pending=null;
    const index=highlights.index;
    const here=index?.idsAt(number);
    if(!here?.has(selected))selected=index?.rows.find(row=>here.has(row.id))?.id;
    for(const [id,button] of buttons){
      if(id===selected)button.setAttribute('aria-current','true');
      else button.removeAttribute('aria-current');
    }
  }
  list.addEventListener('click',event=>{
    const button=event.target.closest('.mark-row');
    if(!visible||!button||!list.contains(button))return;
    const target=highlights.index?.locate(button.dataset.id);
    if(!target)return;
    if(!wide())close();
    selected=target.id;
    pending=target;
    view.jump(target.page,'highlight');
    reveal();
  },{signal});

  function watchRows(index){
    const stop=new win.AbortController(),wanted=new Set();
    let loading=0;
    function pump(){
      while(!stop.signal.aborted&&loading<2&&wanted.size){
        const button=wanted.values().next().value;
        wanted.delete(button);
        observer.unobserve(button);
        loading++;
        const id=button.dataset.id;
        void index.excerpt(id,stop.signal).then(result=>{
          if(!stop.signal.aborted&&highlights.index===index&&result?.id===id){
            button.lastElementChild.textContent=result.text;
          }
        }).catch(()=>{}).finally(()=>{loading--;pump();});
      }
    }
    const observer=new win.IntersectionObserver(entries=>{
      for(const {isIntersecting,target} of entries){
        if(isIntersecting)wanted.add(target);
        else wanted.delete(target);
      }
      pump();
    });
    for(const button of buttons.values())observer.observe(button);
    return ()=>{stop.abort();observer.disconnect();wanted.clear();};
  }

  function hide(){
    visible=false;
    releaseList?.();releaseList=null;
    buttons.clear();
    list.replaceChildren();
  }
  function refresh(){
    if(signal.aborted)return;
    const index=highlights.index,n=index?.rows.length;
    if(drawn!==index){
      drawn=index;
      for(const [number,page] of pages)draw(number,page);
    }
    el('marks-count').textContent=index?label.count(n):'';
    el('marks-status').textContent=index?(n?label.ready:label.empty):(highlights.settled?label.error:label.loading);
    if(!visible)return;
    releaseList?.();releaseList=null;
    buttons.clear();
    const fragment=document.createDocumentFragment();
    if(!n){
      const message=document.createElement('p');
      message.className='marks-empty';
      message.textContent=index?label.noItems:highlights.settled?label.unavailable:label.loading;
      fragment.append(message);
    }
    for(const {id,color,page,endPage} of index?.rows??[]){
      const button=document.createElement('button');
      button.type='button';button.className='mark-row';
      button.dataset.id=id;button.dataset.page=String(page);button.dataset.color=String(color);
      const number=document.createElement('small'),text=document.createElement('span');
      number.textContent=label.page(page===endPage?page:page+'–'+endPage);
      text.textContent=label.jump;
      button.append(number,text);
      fragment.append(button);
      buttons.set(id,button);
    }
    list.replaceChildren(fragment);
    pageChanged(current);
    if(n&&win.IntersectionObserver)releaseList=watchRows(index);
  }
  view.observeHighlights({attach,pageChanged},signal);
  signal.addEventListener('abort',()=>{
    hide();
    win.cancelAnimationFrame(frame);
    win.clearTimeout(timer);
    for(const page of pages.values())page.layer.remove();
    pages.clear();
    drawn=null;
  },{once:true});
  refresh();
  return {open(){visible=true;refresh();},hide,refresh};
}
