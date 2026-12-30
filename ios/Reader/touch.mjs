// Keep the chrome stationary during a pinch. Scale the visible page layers
// while fingers move, then ask the shared renderer for full-resolution pages.
export function pinchZoom(scroller,view,idle,scroll){
  const pages=scroller.querySelector('#pages');
  const distance=([a,b])=>Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY);
  const doc=scroller.ownerDocument;
  const selecting=()=>{
    const selection=doc.getSelection();
    return selection&&!selection.isCollapsed&&
      (scroller.contains(selection.anchorNode)||scroller.contains(selection.focusNode));
  };
  let pan,pinch;
  scroller.addEventListener('touchstart',event=>{
    // WebKit owns long press and the selection handles. The first movement
    // must not hide reader controls and reflow the page under the finger.
    idle();
    pan=null;
    const [a,b]=event.touches;
    if(event.touches.length===1){
      if(!selecting())pan=a;
      return;
    }
    if(event.touches.length!==2||selecting())return;
    // A finger on a separate panel is not part of a page gesture.
    if([a,b].some(touch=>touch.target&&!scroller.contains(touch.target)))return;
    event.preventDefault();
    const rect=pages.getBoundingClientRect();
    const x=(a.clientX+b.clientX)/2,y=(a.clientY+b.clientY)/2;
    // Gaps do not scale, and each sheet is centered on the widest one.
    // Follow the actual page under the fingers through both layout passes.
    const page=doc.elementFromPoint(x,y)?.closest('.pdf-page')??
      pages.children[Number(doc.getElementById('slider').value)-1];
    if(!page)return;
    const box=page.getBoundingClientRect();
    pinch={length:Math.max(1,distance(event.touches)),ratio:1,page,x,y,
      u:(x-box.left)/box.width,v:(y-box.top)/box.height};
    pages.style.transformOrigin=(x-rect.left)+'px '+(y-rect.top)+'px';
  },{passive:false});
  scroller.addEventListener('touchmove',event=>{
    if(!pinch){
      if(!pan)return;
      const [finger]=event.touches;
      if(event.touches.length!==1||finger.identifier!==pan.identifier||selecting()){
        pan=null;
        idle();
      }else if(distance([pan,finger])>=8)scroll();
      return;
    }
    event.preventDefault();
    if(event.touches.length!==2)return;
    pinch.ratio=Math.max(.4,Math.min(2.5,distance(event.touches)/pinch.length));
    pages.style.transform='scale('+pinch.ratio+')';
  },{passive:false});
  const finish=event=>{
    // A remaining finger after a pinch must lift before a fresh pan.
    pan=null;
    if(!pinch){
      if(event.type==='touchcancel'||selecting())idle();
      return;
    }
    pages.style.transform='';
    pages.style.transformOrigin='';
    idle();
    if(event.type!=='touchcancel'&&Math.abs(pinch.ratio-1)>.025){
      view.zoom(pinch.ratio,Number(pinch.page.dataset.page));
      const box=pinch.page.getBoundingClientRect();
      scroller.scrollLeft+=box.left+pinch.u*box.width-pinch.x;
      scroller.scrollTop+=box.top+pinch.v*box.height-pinch.y;
    }
    pinch=null;
  };
  scroller.addEventListener('touchend',finish);
  scroller.addEventListener('touchcancel',finish);
}

// The native bridge receives page changes, never search terms or excerpts.
export function searchHit(page,text,offset,length,select){
  const hits=document.getElementById('hits');
  if(!page){hits.replaceChildren();return;}
  if(hits.childElementCount>=100)return;
  const button=document.createElement('button'),label=document.createElement('b');
  const line=document.createElement('span'),mark=document.createElement('mark');
  button.type='button';
  label.textContent=pageLabel(page);
  mark.textContent=text.slice(offset,offset+length);
  line.append((offset>18?'…':'')+text.slice(Math.max(0,offset-18),offset),mark,
    text.slice(offset+length,offset+length+32)+(offset+length+32<text.length?'…':''));
  button.append(label,line);
  button.onclick=select;
  hits.append(button);
}

function pageLabel(page){
  const lang=document.documentElement.lang;
  return lang.startsWith('en')?'Page '+page:lang.startsWith('ja')?page+' ページ':'第 '+page+(lang==='zh-TW'?' 頁':' 页');
}

export function jumpPanel(total,locale){
  const el=id=>document.getElementById(id);
  const dialog=el('jump'),field=el('target-page'),number=el('page-number'),go=el('go-page');
  const [title,caption,action]=({
    'zh-CN':['跳转页码','共 '+total+' 页','跳转'],
    'zh-TW':['跳轉頁碼','共 '+total+' 頁','跳轉'],
    ja:['ページ移動','全 '+total+' ページ','移動'],
    en:['Go to page',total+' pages','Go']
  })[locale];
  el('jump-title').textContent=title;
  el('page-count').textContent=caption;
  field.setAttribute('aria-label',title);
  go.textContent=action;
  field.max=String(total);
  field.oninput=()=>{go.disabled=!field.validity.valid;};
  const open=()=>{
    field.value=number.value;
    field.oninput();
    dialog.showModal();
    field.focus();
    field.select();
  };
  number.onclick=open;
  number.onkeydown=event=>{if(event.key==='Enter'||event.key===' ')open();};
  el('cancel-jump').onclick=()=>dialog.close();
  dialog.onclick=event=>{if(event.target===dialog)dialog.close();};
  el('jump-form').onsubmit=event=>{
    event.preventDefault();
    if(!field.validity.valid)return;
    dialog.close();
    number.value=field.value;
    number.dispatchEvent(new Event('change'));
  };
}
