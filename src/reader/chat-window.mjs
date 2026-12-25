import {t} from '../i18n.mjs';

const clamp=(value,min,max)=>Math.min(max,Math.max(min,value));
const gap=8;

// One session, with independent in-tab dimensions for the two layouts.
export function installChatWindow(document,signal){
  const win=document.defaultView,$=id=>document.getElementById(id);
  const panel=$('chat-panel'),heading=$('chat-heading'),pop=$('chat-pop');
  const input=$('chat-input'),grip=$('chat-input-resize'),icons=pop.querySelectorAll('svg');
  const dock={},float={};
  let size=dock,drag,inputHeight;
  const floating=()=>size===float;
  function fitInput(){
    const max=Math.max(44,Math.floor((panel.clientHeight||win.innerHeight)*.6)-52);
    if(!inputHeight)input.style.height='auto';
    input.style.height=clamp(inputHeight??Math.min(148,Math.max(52,input.scrollHeight)),44,max)+'px';
  }
  function move(x,y){
    float.left=clamp(x,gap,win.innerWidth-panel.offsetWidth-gap);
    float.top=clamp(y,gap,win.innerHeight-panel.offsetHeight-gap);
    panel.style.left=float.left+'px';panel.style.top=float.top+'px';
  }
  function fit(){
    if(panel.hidden)return;
    panel.style.width=size.width?size.width+'px':'';
    panel.style.height=size.height?size.height+'px':'';
    if(floating())move(float.left??win.innerWidth-panel.offsetWidth-18,float.top??64);
    else{panel.style.left='';panel.style.top='';}
    fitInput();
  }
  const release=()=>{drag=null;};
  pop.onclick=()=>{
    release();
    size=floating()?dock:float;
    panel.dataset.floating=String(floating());
    icons[0].toggleAttribute('hidden',floating());
    icons[1].toggleAttribute('hidden',!floating());
    pop.title=t(floating()?'停靠到右侧':'悬浮窗口');
    pop.setAttribute('aria-label',pop.title);
    fit();
  };
  function resize({edge,box,height},dx,dy){
    if(edge==='move')return move(box.left+dx,box.top+dy);
    if(edge==='input'){
      inputHeight=clamp(height-dy,44,Math.max(44,(panel.clientHeight||win.innerHeight)*.6-52));
      return fitInput();
    }
    const west=edge.includes('w'),north=edge.includes('n');
    if(west||edge.includes('e')){
      const limit=west?box.right-gap:win.innerWidth-box.left-gap;
      size.width=clamp(box.width+(west?-dx:dx),276,limit);
      if(west&&floating())float.left=box.right-size.width;
    }
    if(north||edge.includes('s')){
      const limit=north?box.bottom-gap:win.innerHeight-box.top-gap;
      size.height=clamp(box.height+(north?-dy:dy),260,limit);
      if(north&&floating())float.top=box.bottom-size.height;
    }
    fit();
  }
  function start(edge){
    return {edge,box:panel.getBoundingClientRect(),height:input.getBoundingClientRect().height};
  }
  function handle(node,edge){
    node.addEventListener('pointerdown',event=>{
      if(event.button!==0||drag||event.target.closest('button')||edge==='move'&&!floating())return;
      drag={...start(edge),id:event.pointerId,x:event.clientX,y:event.clientY};
      node.setPointerCapture?.(event.pointerId);
      event.preventDefault();
    },{signal});
    if(edge==='move')return;
    node.addEventListener('dblclick',()=>{
      if(edge==='input')inputHeight=undefined;
      else{size.width=size.height=undefined;}
      fit();
    },{signal});
    if(!['input','w','s'].includes(edge))return;
    node.tabIndex=0;node.setAttribute('role','separator');
    node.setAttribute('aria-orientation',edge==='w'?'vertical':'horizontal');
    node.setAttribute('aria-label',t(edge==='w'?'调整聊天宽度':edge==='s'?'调整聊天高度':'调整输入框高度'));
    node.addEventListener('keydown',event=>{
      const horizontal=edge==='w',step=event.shiftKey?32:8;
      const keys=horizontal?['ArrowLeft','ArrowRight']:['ArrowUp','ArrowDown'];
      if(!keys.includes(event.key))return;
      const delta=event.key===keys[0]?-step:step;
      event.preventDefault();resize(start(edge),horizontal?delta:0,horizontal?0:delta);
    },{signal});
  }
  handle(heading,'move');handle(grip,'input');
  for(const edge of ['w','e','n','s','nw','ne','sw','se']){
    const node=document.createElement('span');
    node.dataset.chatResize=edge;
    panel.append(node);handle(node,edge);
  }
  win.addEventListener('pointermove',event=>{
    if(drag&&drag.id===event.pointerId)resize(drag,event.clientX-drag.x,event.clientY-drag.y);
  },{signal});
  for(const name of ['pointerup','pointercancel','blur'])win.addEventListener(name,release,{signal});
  win.addEventListener('resize',fit,{signal});
  return {fit,fitInput,release};
}
