import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
import {installHighlightUI} from '../src/reader/highlight-ui.mjs';
import {captureHighlight,projectHighlight} from '../src/reader/highlight-geometry.mjs';

const viewport={
  width:100,height:200,
  convertToPdfPoint:(x,y)=>[x-10,205-y],
  convertToViewportPoint:(x,y)=>[x+10,205-y]
};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(t){
  const {window}=new JSDOM(readFileSync(new URL('../src/reader/reader.html',import.meta.url),'utf8'),{pretendToBeVisual:true});
  const {document}=window,$=id=>document.getElementById(id);
  const abort=new window.AbortController();
  t.after(()=>{abort.abort();window.close();});
  const pages=new Map();
  for(const number of [1,2]){
    const node=document.createElement('div');
    node.className='pdf-page';node.dataset.page=String(number);
    node.innerHTML='<div class="textLayer"><span>First run</span><span>Second run</span></div>';
    $('pages').append(node);
    const top=number===1?50:480;
    node.getBoundingClientRect=()=>({left:10,right:210,top,bottom:top+400,width:200,height:400});
    pages.set(number,{node,text:node.firstChild,viewport});
  }
  const range=document.createRange();
  range.setStart(pages.get(1).text.firstChild.firstChild,2);
  range.setEnd(pages.get(2).text.firstChild.firstChild,4);
  window.Range.prototype.getClientRects=function(){
    assert.equal(this.startContainer,this.endContainer);
    if(this.startContainer===range.startContainer){
      assert.equal(this.startOffset,2);
      return [{left:0,right:130.033,top:60,bottom:80},{left:11,right:11,top:200,bottom:208}];
    }
    if(this.endContainer===range.endContainer){
      assert.equal(this.endOffset,4);
      return [{left:90,right:240,top:480,bottom:510}];
    }
    return [{left:60,right:90,top:430,bottom:460}];
  };
  return {window,document,$,range,pages,abort};
}

test('capture clips individual text runs across pages, preserves partial selections and rounds PDF units',t=>{
  const {range,pages}=fixture(t);
  assert.deepEqual(captureHighlight(range,pages),[[1,-10,190,50.02,200],[1,15,5,30,15],[2,30,190,90,205]]);
  pages.delete(2);
  assert.deepEqual(captureHighlight(range,pages),[]);
});
test('selection over the rectangle limit never produces a truncated highlight',t=>{
  const {window,range,pages}=fixture(t);
  window.Range.prototype.getClientRects=()=>Array.from({length:513},(_,i)=>({left:12,right:100,top:52+i*.6,bottom:52.5+i*.6}));
  assert.equal(captureHighlight(range,pages),null);
});
test('render maps PDF coordinates through rotated, zoomed viewports and clips off-page geometry',()=>{
  const rotated={width:400,height:200,convertToViewportPoint:(x,y)=>[2*(y-5),2*(x+10)]};
  assert.deepEqual(projectHighlight([1,0,15,20,45],rotated),{left:5,top:10,width:15,height:20});
  assert.deepEqual(projectHighlight([1,-30,180,0,220],viewport),{left:0,top:0,width:10,height:12.5});
  assert.equal(projectHighlight([1,-60,10,-30,50],viewport),null);
});
test('highlight toolbar saves one logical selection, colors, edits and removes it across page recycling',async t=>{
  const {window,document,$,range,pages,abort}=fixture(t);
  let emit,notify,saved,deleted,closed=0;
  const highlights={
    subscribe(fn){emit=fn;fn([]);return ()=>closed++;},
    onError(fn){notify=fn;return ()=>closed++;},
    async put(item){saved=item;emit([item]);return {ok:true};},
    async remove(id){deleted=id;emit([]);return {ok:true};}
  };
  const ui=installHighlightUI({document,scroller:$('scroller'),signal:abort.signal,highlights,hideSelection(){}});
  const first=new window.AbortController();
  const attach=(page,signal)=>ui.attach(page,pages.get(page),signal);
  attach(1,first.signal);attach(2,abort.signal);
  window.getSelection().addRange(range);
  assert.equal($('selection-highlight').hidden,false);
  $('selection-highlight').click();await tick();
  assert.equal(saved.color,0);assert.equal(saved.rects.length,3);
  assert.match(saved.id,/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
  assert.equal(document.querySelectorAll('.highlight-rect').length,3);
  assert.ok(window.getSelection().isCollapsed);
  first.abort();assert.equal(document.querySelectorAll('.highlight-rect').length,1);
  attach(1,abort.signal);
  const marker=document.querySelector('.highlight-rect');
  assert.equal(marker.tagName,'BUTTON');marker.click();
  assert.equal($('highlight-toolbar').hidden,false);
  assert.equal($('highlight-toolbar').querySelector('[data-color="0"]').getAttribute('aria-pressed'),'true');
  $('highlight-toolbar').querySelector('[data-color="2"]').click();await tick();
  assert.equal(saved.color,2);
  assert.equal(document.querySelectorAll('.highlight-rect[data-color="2"]').length,3);
  pages.get(1).text.dispatchEvent(new window.MouseEvent('click',{bubbles:true,clientX:75,clientY:438}));
  assert.equal($('highlight-toolbar').hidden,false);
  $('highlight-remove').click();await tick();
  assert.equal(deleted,saved.id);assert.equal(document.querySelector('.highlight-rect'),null);
  notify('conflict');assert.ok($('highlight-error').textContent);
  abort.abort();assert.equal(closed,2);
});
test('unavailable storage and oversized selections give feedback without a partial save',async t=>{
  const {window,document,$,range,pages,abort}=fixture(t);
  let calls=0;
  const highlights={subscribe(fn){fn([]);return ()=>{};},async put(){calls++;return {ok:false,error:'storage'};}};
  const ui=installHighlightUI({document,scroller:$('scroller'),signal:abort.signal,highlights,hideSelection(){}});
  for(const [page,entry] of pages)ui.attach(page,entry,abort.signal);
  window.getSelection().addRange(range);
  $('selection-highlight').click();await tick();
  assert.equal(calls,1);assert.equal($('highlight-error').hidden,false);
  assert.equal(document.querySelector('.highlight-rect'),null);
  window.Range.prototype.getClientRects=()=>Array.from({length:513},(_,i)=>({left:10,right:20,top:50+i*.6,bottom:50.4+i*.6}));
  window.getSelection().removeAllRanges();window.getSelection().addRange(range);
  $('selection-highlight').click();await tick();
  assert.equal(calls,1);assert.match($('highlight-error').textContent,/缩短|较短/);
});
