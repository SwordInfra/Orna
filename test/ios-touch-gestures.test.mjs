import test from 'node:test';
import assert from 'node:assert/strict';
import {pinchZoom} from '../ios/Reader/touch.mjs';

function setup(){
  const text={},panel={},selection={isCollapsed:true};
  const box={left:0,top:0,width:360,height:640};
  const page={dataset:{page:'3'},getBoundingClientRect:()=>box};
  const pages={style:{},getBoundingClientRect:()=>box};
  const scroller=Object.assign(new EventTarget(),{
    querySelector:()=>pages,contains:node=>node===text,scrollTop:0,scrollLeft:0,
    ownerDocument:{getSelection:()=>selection,elementFromPoint:()=>({closest:()=>page})},
  });
  const zooms=[];
  let scrolls=0,reading=false;
  pinchZoom(scroller,{zoom:(...args)=>zooms.push(args)},()=>{reading=false;},()=>{reading=true;scrolls++;});
  const finger=(clientX,identifier=0,target=text)=>({clientX,clientY:210,identifier,target});
  function touch(type,...touches){
    const event=Object.assign(new Event('touch'+type,{cancelable:true}),{touches});
    scroller.dispatchEvent(event);
    return event.defaultPrevented;
  }
  return {finger,touch,selection,text,panel,zooms,style:pages.style,scrolls:()=>scrolls,reading:()=>reading};
}

test('long press jitter and native selection handles leave the page and reading position alone',()=>{
  const {finger,touch,selection,text,scrolls,zooms}=setup();
  assert.equal(touch('start',finger(50)),false);
  assert.equal(touch('move',finger(54)),false);
  Object.assign(selection,{isCollapsed:false,anchorNode:text,focusNode:text});
  assert.equal(touch('move',finger(115)),false);
  touch('end');
  // WebKit can briefly collapse the selection when a handle crosses its peer.
  touch('start',finger(100));
  selection.isCollapsed=true;
  assert.equal(touch('move',finger(180)),false);
  touch('end');
  assert.equal(scrolls(),0);
  assert.deepEqual(zooms,[]);
});

test('a deliberate pan tracks reading, but not subsequent selection movement',()=>{
  const {finger,touch,selection,text,panel,reading,scrolls}=setup();
  Object.assign(selection,{isCollapsed:false,anchorNode:panel,focusNode:panel});
  touch('start',finger(50));
  assert.equal(touch('move',{...finger(50),clientY:160}),false);
  assert.equal(reading(),true);
  selection.focusNode=text;
  touch('move',finger(140));
  assert.equal(reading(),false);
  assert.equal(scrolls(),1);
});

test('pinch applies one zoom and cannot turn the last finger into a reading scroll',()=>{
  const {finger,touch,scrolls,zooms,style}=setup();
  const a=finger(40),b=finger(120,1);
  touch('start',a);
  assert.equal(touch('start',a,b),true);
  assert.equal(touch('move',a,finger(160,1)),true);
  assert.equal(style.transform,'scale(1.5)');
  touch('end',a);
  touch('move',finger(130));
  touch('end');
  assert.deepEqual(zooms,[[1.5,3]]);
  assert.equal(style.transform,'');
  assert.equal(scrolls(),0);
  touch('start',finger(60));
  touch('move',finger(100));
  assert.equal(scrolls(),1);
});

test('two contacts on separate panels or an active PDF selection do not start a pinch',()=>{
  const {finger,touch,panel,text,selection,zooms,scrolls}=setup();
  const a=finger(20);
  assert.equal(touch('start',a,finger(160,1,panel)),false);
  assert.equal(touch('move',a,finger(240,1,panel)),false);
  touch('end');
  Object.assign(selection,{isCollapsed:false,anchorNode:text,focusNode:text});
  assert.equal(touch('start',a,finger(160,1)),false);
  assert.equal(touch('move',a,finger(260,1)),false);
  touch('end');
  assert.deepEqual(zooms,[]);
  assert.equal(scrolls(),0);
});

test('cancelled gestures restore the page without committing zoom or reading intent',()=>{
  const {finger,touch,style,scrolls,zooms,reading}=setup();
  const a=finger(25);
  touch('start',a,finger(200,1));
  touch('move',a,finger(95,1));
  touch('cancel',a);
  touch('move',finger(70));
  assert.equal(style.transform,'');
  assert.equal(style.transformOrigin,'');
  assert.equal(scrolls(),0);
  assert.deepEqual(zooms,[]);
  touch('start',a);
  touch('move',finger(90));
  assert.equal(reading(),true);
  touch('cancel');
  assert.equal(reading(),false);
});
