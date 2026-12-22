import test from 'node:test';
import assert from 'node:assert/strict';
import {installReaderView} from '../src/reader/view.mjs';
import {readerVisibleRects,READER_MAX_ACTIVE_PAGES,READER_MAX_CANVAS_PIXELS} from '../src/reader/model.mjs';

// Run the real view and raster sizing with deterministic, uniform page geometry.
// No timing thresholds, PDF decoding or browser-specific layout are involved.
async function fixture(t,{count=100,width=600,height=800,dpr=1,viewport=800,slowPage}={}){
  const frames=[],nodes=new Map(),changes=[],cancelled=[],errors=[];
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
    remove(){this.parent.children=this.parent.children.filter(c=>c!==this);}
    addEventListener(event,fn){this.events[event]=fn;}
    setAttribute(){}
    contains(){return false;}
    querySelectorAll(tag){return this.children.filter(child=>child.tag===tag);}
    getBoundingClientRect(){
      if(this===scroll)return {top:0,bottom:scroll.clientHeight};
      reads++;
      const height=parseFloat(this.style.height),top=16+(+this.dataset.page-1)*(height+14)-scroll.scrollTop;
      return {top,bottom:top+height,height,left:0};
    }
    scrollIntoView(){
      const stride=parseFloat(this.style.height)+14;
      const limit=16+stride*count-14+28-scroll.clientHeight;
      scroll.scrollTop=Math.max(0,Math.min(16+(+this.dataset.page-1)*stride,limit));
    }
  }
  const el=id=>{if(!nodes.has(id))nodes.set(id,new Node(id));return nodes.get(id);};
  const scroll=Object.assign(el('scroller'),{clientHeight:viewport,clientWidth:1250,scrollTop:0});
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
    render(){
      const pixels=slots.flatMap(s=>s.querySelectorAll('canvas')).reduce((sum,c)=>sum+c.width*c.height,0);
      peak=Math.max(peak,pixels);
      if(n!==slowPage)return {promise:Promise.resolve()};
      let finish;
      return {promise:new Promise(resolve=>{finish=resolve;}),cancel(){cancelled.push(n);finish();}};
    },cleanup(){},streamTextContent(){}
  })};
  const view=installReaderView({pdf,TextLayer:class{async render(){}cancel(){}},source:'file:///test.pdf',
    onPage:n=>changes.push(n),onError:e=>errors.push(e)});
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
  return {el,settle,painted,changes,cancelled,peak:()=>peak,
    async jump(n){el('page-number').value=String(n);el('page-number').onchange();await settle();},
    async refresh(size=scroll.clientHeight){scroll.clientHeight=size;reads=0;scroll.events.scroll();await settle();return reads;}
  };
}

test('scroll checks only the visible range of a 20,000-page PDF',async t=>{
  const f=await fixture(t,{count:20000});
  await f.jump(13876);
  const reads=await f.refresh();
  assert.ok(reads<=24,'page geometry reads: '+reads);
  assert.deepEqual(f.painted(),[13875,13876,13877]);
});

test('visible range respects mixed heights, exact boundaries and gaps',()=>{
  const rows=[[0,50],[64,800],[814,900],[914,920]];
  const pages=(top,bottom)=>readerVisibleRects(rows.length,i=>({top:rows[i][0],bottom:rows[i][1]}),top,bottom).map(r=>r.page);
  assert.deepEqual(pages(50,64),[]);
  assert.deepEqual(pages(50,814),[2]);
  assert.deepEqual(pages(799,915),[2,3,4]);
  assert.deepEqual(pages(921,1100),[]);
});

test('zooming out paints every visible page',async t=>{
  const f=await fixture(t);
  for(let i=0;i<20;i++)f.el('zoom-out').onclick();
  await f.settle();
  assert.deepEqual(f.painted(),[1,2,3,4,5,6,7,8]);
});

test('clamped jumps preserve the requested page even when multiple pages fit',async t=>{
  const f=await fixture(t);
  for(let i=0;i<20;i++)f.el('zoom-out').onclick();
  await f.settle();
  await f.jump(100);
  assert.deepEqual(f.changes,[100]);
  assert.deepEqual(f.painted(),[93,94,95,96,97,98,99,100]);
  await f.jump(98);await f.refresh();
  assert.equal(f.el('page-number').value,'98');
  assert.deepEqual(f.changes,[100,98]);
});

test('a fully visible destination survives tiny scrolls without spurious progress writes',async t=>{
  const f=await fixture(t);
  for(let i=0;i<20;i++)f.el('zoom-out').onclick();
  await f.settle();await f.jump(98);
  const scroll=f.el('scroller'),target=f.el('fragment').children[97];
  for(const delta of [-1,-1,2]){
    scroll.scrollTop+=delta;
    await f.refresh();
    const rect=target.getBoundingClientRect();
    assert.ok(rect.top>=0&&rect.bottom<=scroll.clientHeight);
    assert.equal(f.el('page-number').value,'98');
    assert.deepEqual(f.changes,[98]);
  }
  // Releasing a clipped destination must not resurrect it on the way back.
  scroll.scrollTop-=scroll.clientHeight-target.getBoundingClientRect().bottom+5;
  await f.refresh();
  assert.notEqual(f.el('page-number').value,'98');
  scroll.scrollTop=scroll.scrollHeight-scroll.clientHeight;
  await f.refresh();
  assert.equal(f.el('page-number').value,'100');
});

test('scrolling away from a reached end preserves the last page while fully visible',async t=>{
  const f=await fixture(t);
  for(let i=0;i<10;i++)f.el('zoom-out').onclick();
  await f.settle();
  const scroll=f.el('scroller');
  scroll.scrollTop=scroll.scrollHeight-scroll.clientHeight;
  await f.refresh();
  scroll.scrollTop-=2;
  await f.refresh();
  assert.deepEqual(f.changes,[100]);
  scroll.scrollTop=0;
  await f.refresh();
  assert.equal(f.el('page-number').value,'1');
});

test('manual scrolling releases the jump and selects the last page at the bottom',async t=>{
  const f=await fixture(t);
  for(let i=0;i<20;i++)f.el('zoom-out').onclick();
  await f.settle();await f.jump(98);
  const scroll=f.el('scroller');
  scroll.scrollTop=0;await f.refresh();
  assert.equal(f.el('page-number').value,'1');
  scroll.scrollTop=scroll.scrollHeight-scroll.clientHeight;await f.refresh();
  assert.equal(f.el('page-number').value,'100');
});

test('resizing to show extra pages never exceeds the shared pixel budget',async t=>{
  const f=await fixture(t,{width:12000,dpr:16,viewport:200});
  assert.ok(f.painted().length<=READER_MAX_ACTIVE_PAGES);
  await f.refresh(800);
  assert.equal(f.painted().length,9);
  await f.refresh(200);
  assert.ok(f.painted().length<=READER_MAX_ACTIVE_PAGES);
  assert.ok(f.peak()<=READER_MAX_CANVAS_PIXELS*READER_MAX_ACTIVE_PAGES,'peak pixels: '+f.peak());
});

test('a jump cancels stale paint and finishes the latest visible range',async t=>{
  const f=await fixture(t,{slowPage:2});
  await f.jump(80);
  assert.deepEqual(f.cancelled,[2]);
  assert.deepEqual(f.painted(),[79,80,81]);
});
