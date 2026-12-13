// Presentation-only timer: no changes to the document scroll viewport.
// Hover, keyboard focus and open controls hold the overlay visible.
export function createToolbarVisibility({setVisible,isHeld,schedule=setTimeout,cancel=clearTimeout,delay=1200}){
  let visible=false,timer=null,closed=false;
  function clear(){if(timer!==null){cancel(timer);timer=null;}}
  function release(){
    if(closed||!visible||isHeld()||timer!==null)return;
    timer=schedule(()=>{timer=null;if(!closed&&!isHeld()){visible=false;setVisible(false);}},delay);
  }
  function show(){
    if(closed)return;
    clear();
    if(!visible){visible=true;setVisible(true);}
    release();
  }
  return {show,release,close(){closed=true;clear();}};
}

export function installToolbarOverlay(document,signal){
  const bar=document.getElementById('toolbar'),reveal=document.getElementById('toolbar-reveal');
  const panels=['palette-panel','search-panel'].map(id=>document.getElementById(id));
  let hovered=false;
  const held=()=>hovered||panels.some(p=>!p.hidden)||
    (bar.contains(document.activeElement)&&(document.activeElement.matches('input,:focus-visible')));
  const controller=createToolbarVisibility({setVisible:v=>{bar.dataset.visible=String(v);},isHeld:held});
  const show=()=>controller.show(),release=()=>controller.release();
  for(const node of [bar,reveal]){
    node.addEventListener('pointerenter',()=>{hovered=true;show();},{signal});
    node.addEventListener('pointerleave',()=>{hovered=false;release();},{signal});
  }
  reveal.addEventListener('pointerdown',()=>{show();},{signal});
  document.addEventListener('pointermove',event=>{
    if(event.clientY<=12)show();
    else if(!bar.contains(event.target)&&!reveal.contains(event.target)){hovered=false;release();}
  },{passive:true,signal});
  bar.addEventListener('focusin',show,{signal});
  bar.addEventListener('focusout',()=>queueMicrotask(release),{signal});
  document.addEventListener('keydown',event=>{if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='f')show();},{signal});
  signal.addEventListener('abort',()=>controller.close(),{once:true});
  show();
  return {show,release};
}
