import {t} from '../i18n.mjs';

// The same panel changes layout. Docking never creates a second chat or port.
export function installChatWindow(document,signal){
  const win=document.defaultView,$=id=>document.getElementById(id);
  const panel=$('chat-panel'),heading=$('chat-heading'),pop=$('chat-pop'),pin=$('chat-pin');
  const icons=pop.querySelectorAll('svg');
  let floating=false,pinned=false,position,drag;
  function label(button,key){
    button.title=t(key);
    button.setAttribute('aria-label',button.title);
  }
  function move(x,y){
    const left=Math.max(8,Math.min(x,win.innerWidth-panel.offsetWidth-8));
    const top=Math.max(8,Math.min(y,win.innerHeight-panel.offsetHeight-8));
    position={left,top};
    panel.style.left=left+'px';panel.style.top=top+'px';
  }
  function fit(){
    if(!floating||panel.hidden)return;
    move(position?.left??win.innerWidth-panel.offsetWidth-18,position?.top??64);
  }
  function setPin(value){
    pinned=value;drag=null;
    panel.dataset.pinned=String(pinned);
    pin.setAttribute('aria-pressed',String(pinned));
    label(pin,pinned?'取消固定':'固定位置');
  }
  pop.onclick=()=>{
    floating=!floating;
    panel.dataset.floating=String(floating);
    setPin(false);
    pin.hidden=!floating;
    icons[0].toggleAttribute('hidden',floating);
    icons[1].toggleAttribute('hidden',!floating);
    label(pop,floating?'停靠到右侧':'悬浮窗口');
    if(floating)fit();
    else{panel.style.removeProperty('left');panel.style.removeProperty('top');}
  };
  pin.onclick=()=>setPin(!pinned);
  heading.addEventListener('pointerdown',event=>{
    if(!floating||pinned||event.button!==0||event.target.closest('button'))return;
    const {left,top}=panel.getBoundingClientRect();
    drag={id:event.pointerId,x:event.clientX-left,y:event.clientY-top};
    heading.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  },{signal});
  win.addEventListener('pointermove',event=>{
    if(drag&&drag.id===event.pointerId)move(event.clientX-drag.x,event.clientY-drag.y);
  },{signal});
  const release=()=>{drag=null;};
  for(const name of ['pointerup','pointercancel','blur'])win.addEventListener(name,release,{signal});
  win.addEventListener('resize',fit,{signal});
  return {fit,release};
}
