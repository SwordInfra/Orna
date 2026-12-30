import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {readFileSync} from 'node:fs';
import {installReaderView} from '../src/reader/view.mjs';
import {installMarks} from '../ios/Reader/marks.mjs';
import {createHighlightIndex} from '../ios/Reader/highlight-index.mjs';

const first='00000000-0000-4000-8000-000000000001',second='00000000-0000-4000-8000-000000000002';
const items=[{id:first,color:1,rects:[[1,10,160,60,180],[2,10,40,20,60]]},
  {id:second,color:3,rects:[[4,60,10,90,30]]}];
const normal={width:100,height:200,convertToViewportPoint:(x,y)=>[x,200-y]};
const rotated={width:400,height:200,convertToViewportPoint:(x,y)=>[y*2,x*2]};
const tick=()=>new Promise(resolve=>setImmediate(resolve));

function fixture(t,{wide=false,locale='zh-CN'}={}){
  const {window:win}=new JSDOM('<header id="toolbar"></header><main id="scroller"></main><footer id="navigation"></footer>'+
    '<div id="marks-count"></div><div id="marks-status"></div><div id="marks-list"></div>');
  const {document}=win,el=id=>document.getElementById(id),list=el('marks-list');
  const abort=new win.AbortController(),{signal}=abort;
  t.after(()=>{abort.abort();win.close();});
  const frames=new Map(),jumps=[],queued=[],reads=[];
  let listener,closes=0,callback,next=0;
  win.requestAnimationFrame=fn=>{frames.set(++next,fn);return next;};
  win.cancelAnimationFrame=n=>frames.delete(n);
  function flush(){for(const [key,fn] of frames){frames.delete(key);fn();}}
  win.IntersectionObserver=class{
    constructor(fn){callback=fn;}
    observe(button){queued.push(button);}
    unobserve(){}
    disconnect(){queued.length=0;}
  };
  const scroller=el('scroller');
  scroller.getBoundingClientRect=()=>({top:0,bottom:480,left:0,right:320,width:320,height:480});
  el('toolbar').getBoundingClientRect=()=>({bottom:44});
  el('navigation').getBoundingClientRect=()=>({top:430});
  const view={
    observeHighlights(layer){listener=layer;listener.pageChanged(1);},
    jump(n){jumps.push(n);listener.pageChanged(n);}
  };
  const highlights={index:null,settled:false};
  const marks=installMarks({document,view,highlights,signal,locale,wide:()=>wide,close(){closes++;marks.hide();}});
  function mount(number,viewport=normal){
    const page=new win.AbortController(),node=document.createElement('div'),text=document.createElement('div');
    node.getBoundingClientRect=()=>({top:0,left:0,height:2000,width:800});
    node.append(text);scroller.append(node);
    listener.attach(number,{node,text,viewport},page.signal);
    return {node,text,drop:()=>page.abort()};
  }
  function ready(data=items){
    highlights.index=createHighlightIndex({pdf:{numPages:4},items:data,signal});
    highlights.index.excerpt=id=>new Promise(done=>reads.push({id,done}));
    highlights.settled=true;
    marks.refresh();
  }
  return {win,marks,abort,list,mount,ready,highlights,el,flush,reads,jumps,queued,scroller,
    visible:(...buttons)=>callback(buttons.map(target=>({target,isIntersecting:true}))),
    closes:()=>closes,page:n=>listener.pageChanged(n)};
}

test('read-only layers cover every marked page and follow viewport rotation and remount',t=>{
  const f=fixture(t),one=f.mount(1),two=f.mount(2);
  assert.equal(one.node.querySelector('.highlight-rect'),null);
  f.ready();
  const layer=one.node.firstElementChild;
  assert.equal(layer.nextElementSibling,one.text);
  assert.equal(layer.className,'highlight-layer');
  assert.equal(layer.getAttribute('aria-hidden'),'true');
  const rect=layer.firstElementChild;
  assert.equal(rect.tagName,'SPAN');
  assert.equal(rect.dataset.id,first);
  assert.equal(rect.dataset.color,'1');
  assert.deepEqual([rect.style.top,rect.style.left,rect.style.height,rect.style.width],['10%','10%','10%','50%']);
  assert.equal(two.node.querySelector('.highlight-rect').dataset.id,first);
  assert.equal(two.node.querySelector('.highlight-rect').style.top,'70%');
  one.drop();
  assert.equal(one.node.querySelector('.highlight-layer'),null);
  const remounted=f.mount(1,rotated);
  const changed=remounted.node.querySelector('.highlight-rect');
  assert.deepEqual([changed.style.left,changed.style.top,changed.style.width,changed.style.height],['80%','10%','10%','50%']);
  assert.deepEqual(f.reads,[]);
  assert.deepEqual(f.jumps,[]);
  f.abort.abort();
  assert.equal(f.scroller.querySelector('.highlight-layer'),null);
});

test('the list loads visible excerpts only, renders text literally and drops late rows after dismissal',async t=>{
  const f=fixture(t);
  f.marks.open();
  assert.equal(f.el('marks-status').textContent,'正在同步…');
  f.ready();
  assert.equal(f.el('marks-count').textContent,'共 2 处');
  assert.equal(f.el('marks-status').textContent,'已同步');
  const [a,b]=f.queued;
  assert.equal(a.querySelector('small').textContent,'第 1–2 页');
  assert.equal(a.dataset.page,'1');
  assert.equal(a.getAttribute('aria-current'),'true');
  assert.equal(b.dataset.color,'3');
  assert.deepEqual(f.reads,[]);
  f.visible(b);
  assert.deepEqual(f.reads.map(r=>r.id),[second]);
  f.reads[0].done({id:second,text:'<b>原文</b>'});
  await tick();
  assert.equal(b.querySelector('span').textContent,'<b>原文</b>');
  assert.equal(b.querySelector('b'),null);
  f.visible(a);
  f.marks.hide();
  f.marks.open();
  f.reads[1].done({id:first,text:'stale'});
  await tick();
  assert.ok(!f.list.textContent.includes('stale'));
  f.page(2);
  assert.equal(f.list.querySelector('[aria-current]').dataset.id,first);
  f.page(4);
  assert.equal(f.list.querySelector('[aria-current]').dataset.id,second);
  assert.deepEqual(f.jumps,[]);
});

test('phone closes on deliberate navigation and waits for the real destination viewport',t=>{
  const f=fixture(t);
  f.ready();f.marks.open();
  f.queued[1].querySelector('span').click();
  assert.equal(f.closes(),1);
  assert.deepEqual(f.jumps,[4]);
  assert.equal(f.scroller.scrollTop,0);
  const old=f.mount(4,rotated);
  old.drop();
  const page=f.mount(4);
  f.flush();
  assert.ok(f.scroller.scrollTop>1200);
  assert.ok(f.scroller.scrollLeft>0);
  assert.equal(page.node.querySelector('[data-current=true]').dataset.id,second);
  assert.deepEqual(f.jumps,[4]);
});

test('iPad retains the list, repeated taps outrank stale page loads and repaint never navigates',t=>{
  const f=fixture(t,{wide:true,locale:'en'});
  f.ready();f.marks.open();
  f.queued[1].click();f.queued[0].click();
  const latest=f.mount(1);
  f.mount(4);
  f.flush();
  assert.equal(f.closes(),0);
  assert.ok(f.scroller.scrollTop<300);
  assert.equal(latest.node.querySelector('[data-current=true]').dataset.id,first);
  assert.equal(f.list.querySelector('[aria-current=true]').dataset.id,first);
  assert.equal(f.el('marks-count').textContent,'2 highlights');
  latest.drop();
  f.mount(1,rotated);
  f.flush();
  assert.deepEqual(f.jumps,[4,1]);
});

test('unavailable and empty are distinct and do not fabricate annotations',t=>{
  const f=fixture(t);
  f.highlights.settled=true;
  f.marks.open();
  assert.equal(f.el('marks-status').textContent,'高亮暂不可用');
  assert.equal(f.el('marks-count').textContent,'');
  f.highlights.index=createHighlightIndex({pdf:{numPages:4},items:[],signal:f.abort.signal});
  f.marks.refresh();
  assert.equal(f.el('marks-status').textContent,'暂无高亮');
  assert.equal(f.el('marks-count').textContent,'共 0 处');
  assert.ok(f.list.querySelector('.marks-empty'));
  assert.equal(f.list.querySelector('button'),null);
});

test('a mark on the last line keeps its own page visible and gaps in a selection stay unmarked',t=>{
  const f=fixture(t,{wide:true});
  f.ready([{...items[0],rects:[[1,10,0,80,3],[3,20,40,50,60]]}]);
  f.marks.open();
  f.page(2);
  assert.equal(f.list.querySelector('[aria-current]'),null);
  f.queued[0].click();
  const target=f.mount(1);
  f.flush();
  assert.equal(f.scroller.scrollTop,2000-430);
  assert.equal(target.node.querySelector('[data-current]').dataset.id,first);
  assert.deepEqual(f.jumps,[1]);
});

test('manual scrolling or closing a document wins over a delayed jump',t=>{
  const f=fixture(t,{wide:true});
  f.ready();f.marks.open();
  f.queued[1].click();
  f.scroller.dispatchEvent(new f.win.Event('pointerdown'));
  const page=f.mount(4);
  f.flush();
  assert.equal(f.scroller.scrollTop,0);
  assert.equal(page.node.querySelector('[data-current]'),null);
  f.queued[1].click();
  f.abort.abort();
  f.flush();
  assert.equal(f.scroller.scrollTop,0);
  assert.equal(f.list.childElementCount,0);
});

test('the shared reader reports deliberate highlight jumps, including the saved page, never opening or repaint',async t=>{
  const html=readFileSync(new URL('../ios/Reader/index.html',import.meta.url),'utf8');
  const {window:win}=new JSDOM(html),{document}=win;
  win.HTMLElement.prototype.scrollIntoView=()=>{};
  const globals={document,AbortController:win.AbortController,requestAnimationFrame:()=>{},
    ResizeObserver:class{observe(){}disconnect(){}},matchMedia:()=>({addEventListener(){},removeEventListener(){}})};
  for(const [key,value] of Object.entries(globals)){
    const original=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true});
    t.after(()=>{if(original)Object.defineProperty(globalThis,key,original);else delete globalThis[key];});
  }
  for(const id of ['marks-count','marks-status','marks-list']){
    if(!document.getElementById(id))document.body.append(Object.assign(document.createElement('div'),{id}));
  }
  const abort=new win.AbortController(),{signal}=abort,changes=[];
  // Keep the raster pending to isolate page intent from scroll/layout events.
  const pdf={numPages:4,getPage:async()=>({
    getViewport:({scale})=>({width:600*scale,height:800*scale,scale}),
    render(){let cancel;return {promise:new Promise(r=>{cancel=r;}),cancel};},cleanup(){}
  })};
  const view=installReaderView({pdf,source:'file:///test.pdf',initialPage:4,
    onPage:(page,{fromJump})=>changes.push([page,fromJump])});
  t.after(()=>{view.close();abort.abort();win.close();});
  const highlights={index:createHighlightIndex({pdf,items,signal})};
  const marks=installMarks({document,view,highlights,signal,wide:()=>true,locale:'en'});
  await view.ready;
  marks.open();
  assert.equal(view.isPageActive(4),true);
  assert.equal(document.querySelector('.mark-row[aria-current]').dataset.page,'4');
  assert.deepEqual(changes,[]);
  document.querySelector('.mark-row[data-page="4"]').click();
  document.querySelector('.mark-row[data-page="1"]').click();
  view.zoom(1.2);
  assert.deepEqual(changes,[[4,true],[1,true]]);
  view.jump(4,{restore:true});
  assert.deepEqual(changes.at(-1),[4,false]);
});
