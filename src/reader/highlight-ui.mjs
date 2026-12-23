import {t} from '../i18n.mjs';
import {selectionPosition} from './translation.mjs';
import {captureHighlight,projectHighlight} from './highlight-geometry.mjs';

const messages={
  limit:'本书高亮已达上限。请移除部分高亮或缩短选区。',
  storage:'高亮保存失败，请检查本地存储后重试。',
  unavailable:'高亮暂不可用，请重新打开文档。',
  conflict:'高亮同步冲突，请检查最新高亮后重试。',
  selection:'请重新选择文本或缩短选区。'
};

export function installHighlightUI({document,scroller,signal,highlights,hideSelection}){
  const win=document.defaultView,$=id=>document.getElementById(id);
  const add=$('selection-highlight'),toolbar=$('highlight-toolbar'),error=$('highlight-error');
  const colors=toolbar.querySelectorAll('[data-color]');
  const pages=new Map(),byPage=new Map();
  let editing=null,timer,busy=false;
  function report(code){
    if(signal.aborted)return;
    error.textContent=t(messages[code]||messages.unavailable);error.hidden=false;
    clearTimeout(timer);timer=setTimeout(()=>{error.hidden=true;},5000);
  }
  function hide(){
    toolbar.hidden=true;editing=null;
  }
  function edit({item,mark},keyboard){
    editing={item,mark};
    for(const button of colors)button.setAttribute('aria-pressed',String(+button.dataset.color===item.color));
    toolbar.hidden=false;
    const pos=selectionPosition(mark.getBoundingClientRect(),
      {left:0,top:0,right:win.innerWidth,bottom:win.innerHeight},toolbar.offsetWidth,toolbar.offsetHeight);
    toolbar.style.left=pos.left+'px';toolbar.style.top=pos.top+'px';
    if(keyboard)toolbar.querySelector('[aria-pressed=true]').focus({preventScroll:true});
  }
  function draw(number,page){
    const fragment=document.createDocumentFragment(),seen=new Set();
    page.marks=[];
    for(const {item,rect} of byPage.get(number)??[]){
      const box=projectHighlight(rect,page.viewport);
      if(!box)continue;
      const first=!seen.has(item.id),mark=document.createElement(first?'button':'span');
      if(first){
        mark.type='button';mark.setAttribute('aria-label',t('编辑高亮'));
        mark.setAttribute('aria-controls','highlight-toolbar');seen.add(item.id);
      }else mark.setAttribute('aria-hidden','true');
      mark.className='highlight-rect';mark.dataset.id=item.id;mark.dataset.color=String(item.color);
      for(const [key,value] of Object.entries(box))mark.style[key]=value+'%';
      page.marks.push({mark,item,box});fragment.append(mark);
    }
    page.layer.replaceChildren(fragment);
  }
  function attach(number,{node,text,viewport},pageSignal){
    const layer=document.createElement('div');
    layer.className='highlight-layer';node.insertBefore(layer,text);
    const page={node,text,viewport,layer};
    pages.set(number,page);draw(number,page);
    pageSignal.addEventListener('abort',()=>{
      if(editing&&layer.contains(editing.mark))hide();
      layer.remove();pages.delete(number);
    },{once:true});
  }
  function update(items){
    if(signal.aborted)return;
    hide();byPage.clear();
    for(const item of items)for(const rect of item.rects){
      if(!byPage.has(rect[0]))byPage.set(rect[0],[]);
      byPage.get(rect[0]).push({item,rect});
    }
    for(const [number,page] of pages)draw(number,page);
  }
  async function save(action){
    if(busy||signal.aborted)return;
    busy=true;add.disabled=true;error.hidden=true;hide();
    try{
      const result=await action();
      if(!result?.ok)report(result?.error);
    }catch{report('storage');}
    finally{busy=false;add.disabled=false;}
  }
  add.hidden=false;
  add.addEventListener('click',()=>{
    const selection=win.getSelection();
    const rects=selection?.rangeCount&&captureHighlight(selection.getRangeAt(0),pages);
    if(!rects?.length){report('selection');return;}
    selection.removeAllRanges();hideSelection();
    void save(()=>highlights.put({id:win.crypto.randomUUID(),color:0,rects}));
  },{signal});
  // The decoration never steals pointer events from PDF.js. Hit-test only on
  // click, against cached rectangles for this page, after selection has ended.
  scroller.addEventListener('click',event=>{
    if(busy||!win.getSelection()?.isCollapsed)return;
    const node=event.target.closest('.pdf-page'),page=pages.get(Number(node?.dataset.page));
    if(!page?.marks.length)return;
    const keyboard=event.target.classList.contains('highlight-rect');
    const bounds=node.getBoundingClientRect();
    const x=(event.clientX-bounds.left)*100/bounds.width,y=(event.clientY-bounds.top)*100/bounds.height;
    const hit=page.marks.findLast(({mark,box})=>keyboard?mark===event.target:
      x>=box.left&&x<=box.left+box.width&&y>=box.top&&y<=box.top+box.height);
    if(hit)edit(hit,keyboard);
  },{signal});
  for(const button of colors)button.addEventListener('click',()=>{
    if(!editing)return;
    const {item}=editing,color=Number(button.dataset.color);
    if(item.color===color){hide();return;}
    void save(()=>highlights.put({...item,color}));
  },{signal});
  $('highlight-remove').addEventListener('click',()=>{
    if(!editing)return;
    const {id}=editing.item;
    void save(()=>highlights.remove(id));
  },{signal});
  document.addEventListener('pointerdown',event=>{if(!toolbar.contains(event.target))hide();},{signal});
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&editing){
      if(toolbar.contains(document.activeElement))editing.mark.focus({preventScroll:true});
      hide();
    }
  },{signal});
  scroller.addEventListener('scroll',hide,{passive:true,signal});
  win.addEventListener('resize',hide,{signal});
  const unsubscribe=highlights.subscribe(update),stopErrors=highlights.onError?.(report);
  signal.addEventListener('abort',()=>{
    clearTimeout(timer);hide();error.hidden=true;add.hidden=true;
    unsubscribe?.();stopErrors?.();
  },{once:true});
  return {attach};
}
