import {flowFigures} from './flow-figures.mjs';

// Keep body size under the reader's control. Scale the surrounding typography
// from the source while keeping display type and footnotes readable on phones.
// Reserve space in the same 48 MP working set as the page raster. Thumbnails
// across all visible pages cost at most 15% of their source surfaces.
const fraction=.15,detailPixels=3_000_000;
export const illustrationBudget={fraction,detailPixels};

const type={
  title:['h1',1.45,1.68],heading:['h2',1.2,1.44],subhead:['h3',1.06,1.2],
  small:['p',.82,.95],caption:['p',.78,.9],text:['p',1,1]
};

function paragraph({kind,text,size,lead},em){
  const [tag,min,max]=type[kind];
  const node=document.createElement(tag);
  node.dir='auto';
  node.className=kind==='text'?'flow-body':'flow-'+kind;
  if(kind!=='text')node.style.fontSize=Math.min(max,Math.max(min,size/em))+'em';
  if(lead){
    const bold=document.createElement('strong');
    bold.textContent=lead;
    node.append(bold,text.slice(lead.length));
  }else node.textContent=text;
  return node;
}

// No second PDF render on the reading path. Downsample only the chosen
// regions and bound their combined pixel count independently of source DPI.
function thumbnail(source,figure,state,budget){
  const sx=source.width/state.pageWidth,sy=source.height/state.pageHeight;
  const x=figure.x*sx,y=figure.top*sy,w=(figure.end-figure.x)*sx,h=(figure.bottom-figure.top)*sy;
  const scale=Math.min(1,1600/w,2048/h,Math.sqrt(budget/(w*h)));
  const canvas=document.createElement('canvas');
  canvas.width=Math.max(1,Math.floor(w*scale));
  canvas.height=Math.max(1,Math.floor(h*scale));
  canvas.getContext('2d').drawImage(source,x,y,w,h,0,0,canvas.width,canvas.height);
  return canvas;
}

export function flowArticle(node,page,state,viewer){
  const article=document.createElement('article');
  article.className='flow-text';
  const source=node.querySelector(':scope > canvas');
  const {blocks,bodySize}=state;
  const figures=page.rotate?[]:flowFigures(source,state,page.imageCoordinates);
  let cursor=0;
  for(let i=0;i<=blocks.length;i++){
    while(figures[cursor]?.before===i){
      const region=figures[cursor++];
      try{
        const budget=Math.min(2_000_000,source.width*source.height*fraction);
        const preview=thumbnail(source,region,state,budget/figures.length);
        const button=document.createElement('button');
        button.type='button';
        button.className='flow-figure';
        button.setAttribute('aria-label',viewer.label);
        button.setAttribute('aria-haspopup','dialog');
        button.append(preview);
        button.onclick=event=>{
          event.stopPropagation();
          if(document.getSelection()?.isCollapsed)viewer.show(article,page,region,state,preview);
        };
        article.append(button);
      }catch{state.reason='partial';}
    }
    if(i<blocks.length)article.append(paragraph(blocks[i],bodySize));
  }
  return article;
}

// The modal owns one temporary surface. Repaint the visible crop from PDF
// operators for legible chart labels without allocating a zoomed full page.
export function figureViewer(locale,signal){
  const [label,close]=({
    'zh-CN':['查看原图','关闭原图'],'zh-TW':['檢視原圖','關閉原圖'],
    ja:['画像を表示','画像を閉じる'],en:['View figure','Close figure']
  })[locale]??['View figure','Close figure'];
  const dialog=document.getElementById('figure-viewer');
  if(!dialog)return;
  const port=document.getElementById('figure-port'),exit=document.getElementById('figure-close');
  const buttons=Array.from(dialog.querySelectorAll('footer button'));
  document.getElementById('figure-title').textContent=label;
  exit.setAttribute('aria-label',close);
  let owner,task,canvas,scale,restore;
  const observer=new ResizeObserver(()=>{if(canvas&&dialog.open)zoom(scale);});
  function zoom(value){
    scale=value;
    for(const [i,button] of buttons.entries())button.setAttribute('aria-pressed',String(value===i+1));
    const {width,height}=canvas;
    const fit=Math.min(port.clientWidth/width,port.clientHeight/height);
    canvas.style.width=width*fit*value+'px';
    port.scrollLeft=(port.scrollWidth-port.clientWidth)/2;
    port.scrollTop=(port.scrollHeight-port.clientHeight)/2;
  }
  function clear(){
    observer.disconnect();
    task?.cancel();
    if(canvas)restore();
    restore=null;
    owner=task=canvas=null;
    port.replaceChildren();
  }
  function hide(article){
    if(article&&article!==owner)return;
    if(dialog.open)dialog.close();
    clear();
  }
  exit.onclick=()=>hide();
  dialog.onclose=()=>{if(!dialog.open)clear();};
  dialog.onkeydown=e=>e.stopPropagation();
  signal.addEventListener('abort',()=>hide(),{once:true});
  for(const [i,b] of buttons.entries())b.onclick=()=>zoom(i+1);
  function show(article,page,box,state,preview){
    if(dialog.open||signal.aborted)return;
    owner=article;
    const w=box.end-box.x,h=box.bottom-box.top;
    const factor=Math.min(3072/w,3072/h,Math.sqrt(detailPixels/(w*h)));
    // Move the existing thumbnail while the larger crop is rendering.
    const button=preview.parentElement;
    button.style.aspectRatio=preview.width+'/'+preview.height;
    canvas=preview;
    restore=()=>{
      if(canvas!==preview)canvas.width=canvas.height=0;
      preview.style.width='';
      button.append(preview);
      button.style.aspectRatio='';
    };
    port.append(preview);
    dialog.showModal();
    zoom(1);
    observer.observe(port);
    // Render into a separate crop to avoid clearing the preview during paint.
    const detail=document.createElement('canvas');
    detail.width=Math.max(1,Math.ceil(w*factor));
    detail.height=Math.max(1,Math.ceil(h*factor));
    try{
      const viewport=page.getViewport({scale:1});
      const sx=state.pageWidth*factor/viewport.width,sy=state.pageHeight*factor/viewport.height;
      const rendering=task=page.render({canvas:detail,viewport,transform:[sx,0,0,sy,-box.x*factor,-box.top*factor]});
      rendering.promise.then(()=>{
        if(task!==rendering)return;
        detail.style.width=preview.style.width;
        preview.replaceWith(detail);
        canvas=detail;
      }).catch(()=>{}).finally(()=>{
        if(task===rendering)task=null;
        if(canvas!==detail)detail.width=detail.height=0;
      });
    }catch{detail.width=detail.height=0;}
  }
  return {label,show,hide};
}
