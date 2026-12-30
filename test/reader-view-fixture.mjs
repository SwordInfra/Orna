import assert from 'node:assert/strict';
import {installReaderView} from '../src/reader/view.mjs';

// Run the real view and raster sizing with deterministic, uniform page geometry.
// No timing thresholds, PDF decoding or browser-specific layout are involved.
export async function readerViewFixture(t,{initialPage,onPage,count=100,width=600,height=800,dpr=1,viewport=800,slowPage}={}){
  const frames=[],nodes=new Map(),changes=[],cancelled=[],errors=[],draws=[];
  let reads=0,peak=0;
  class Node {
    constructor(tag){
      this.tag=tag;this.dataset={};this.style={setProperty(){}};
      this.children=[];this.events={};this.hidden=true;
    }
    append(...children){
      for(const child of children)if(child instanceof Node){this.children.push(child);child.parent=this;}
    }
    replaceChildren(){this.children=[];}
    cloneNode(){
      const node=new Node(this.tag);
      node.className=this.className;
      Object.assign(node.style,this.style);
      return node;
    }
    remove(){this.parent.children=this.parent.children.filter(c=>c!==this);}
    addEventListener(event,fn){this.events[event]=fn;}
    setAttribute(){}
    contains(){return false;}
    querySelectorAll(tag){return this.children.filter(child=>child.tag===tag);}
    getBoundingClientRect(){
      if(this===scroll)return {top:0,left:0,bottom:scroll.clientHeight};
      reads++;
      const height=parseFloat(this.style.height),top=16+(+this.dataset.page-1)*(height+14)-scroll.scrollTop;
      const width=parseFloat(this.style.width);
      return {top,bottom:top+height,height,width,left:Math.max(0,(scroll.clientWidth-width)/2)-scroll.scrollLeft};
    }
    scrollIntoView(){
      const stride=parseFloat(this.style.height)+14;
      const limit=16+stride*count-14+28-scroll.clientHeight;
      scroll.scrollTop=Math.max(0,Math.min(16+(+this.dataset.page-1)*stride,limit));
    }
  }
  const el=id=>{if(!nodes.has(id))nodes.set(id,new Node(id));return nodes.get(id);};
  const scroll=Object.assign(el('scroller'),{clientHeight:viewport,clientWidth:1250,scrollTop:0,scrollLeft:0});
  const globals={
    document:Object.assign(el('doc'),{getElementById:id=>id==='selection-toolbar'?null:el(id),documentElement:el('html'),createElement:tag=>new Node(tag),createDocumentFragment:()=>el('fragment')}),
    requestAnimationFrame:fn=>frames.push(fn),ResizeObserver:class{observe(){}disconnect(){}},
    devicePixelRatio:dpr,matchMedia:()=>({addEventListener(){},removeEventListener(){}})
  };
  for(const [name,value] of Object.entries(globals)){
    const previous=Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{value,configurable:true});
    t.after(()=>{if(previous)Object.defineProperty(globalThis,name,previous);else delete globalThis[name];});
  }
  const slots=el('fragment').children;
  Object.defineProperty(scroll,'scrollHeight',{get:()=>16+(parseFloat(slots[0].style.height)+14)*count-14+28});
  const painted=()=>slots.filter(n=>n.dataset.painted).map(n=>+n.dataset.page);
  const pdf={numPages:count,getOutline:async()=>[],getPage:async n=>({
    getViewport:({scale})=>({width:width*scale,height:height*scale,scale}),
    render({canvas}){
      draws.push({page:n,slots:slots.length});
      const canvases=new Set(slots.flatMap(s=>s.querySelectorAll('canvas')));
      canvases.add(canvas);
      const pixels=[...canvases].reduce((sum,c)=>sum+c.width*c.height,0);
      peak=Math.max(peak,pixels);
      if(n!==slowPage)return {promise:Promise.resolve()};
      let finish;
      return {promise:new Promise(resolve=>{finish=resolve;}),cancel(){cancelled.push(n);finish();}};
    },cleanup(){},streamTextContent(){}
  })};
  const view=installReaderView({pdf,TextLayer:class{async render(){}cancel(){}},source:'file:///test.pdf',initialPage,
    onPage:(n,change)=>{changes.push(n);onPage?.(n,change);},onError:e=>errors.push(e)});
  t.after(()=>view.close());
  async function settle(){
    for(let i=0;frames.length;i++){
      assert.ok(i<50,'renderer must converge');
      for(const callback of frames.splice(0))callback();
      await new Promise(resolve=>setImmediate(resolve));
    }
    assert.deepEqual(errors,[]);
  }
  await view.ready;await settle();
  return {el,settle,painted,changes,cancelled,draws,close:view.close,scrub:view.scrub,endScrub:view.endScrub,peak:()=>peak,
    async jump(n){el('page-number').value=String(n);el('page-number').onchange();await settle();},
    async refresh(size=scroll.clientHeight){scroll.clientHeight=size;reads=0;scroll.events.scroll();await settle();return reads;}
  };
}
