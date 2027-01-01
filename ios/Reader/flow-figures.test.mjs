import test from 'node:test';
import assert from 'node:assert/strict';
import {flowFigures} from './flow-figures.mjs';

const base={pageWidth:300,pageHeight:400,bodySize:10,turn:0};
const block=(top,bottom,side=0,kind='text')=>({top,bottom,side,kind});
function original(rects,paper=[255,250,241],color=[28,28,28]){
  const data=new Uint8ClampedArray(300*400*4);
  const bg=[...paper,255],ink=[...color,255];
  for(let i=0;i<data.length;i+=4)data.set(bg,i);
  for(const [l,t,r,b] of rects){
    for(let y=t;y<b;y++)for(let x=l;x<r;x++)data.set(ink,(y*300+x)*4);
  }
  const ctx={drawImage(){},getImageData(){return {data};}};
  return {width:600,height:800,ownerDocument:{createElement:()=>({getContext:()=>ctx})}};
}

test('right column chart precedes its caption, not the adjacent text or page logo',()=>{
  const blocks=[block(43,76),block(82,355,1),block(162,189,2,'caption'),block(198,350,2)];
  const canvas=original([[220,2,255,36],[15,84,140,210],[162,80,165,158],
    [162,155,280,158],[176,85,192,149],[219,89,260,149],[165,162,275,170]]);
  const figures=flowFigures(canvas,{...base,gutter:150,blocks});
  assert.equal(figures.length,1);
  const [f]=figures;
  assert.equal(f.before,2);
  assert.ok(f.x>=150&&f.x<=162&&f.end>=280);
  assert.ok(f.top>=76&&f.top<=80&&f.bottom>=158&&f.bottom<=162);
});

test('a spanning chart on night paper appears once, even when followed by two columns',()=>{
  const blocks=[block(25,60),block(146,160,0,'caption'),block(166,345,1),block(170,344,2)];
  const canvas=original([[20,66,280,140]],[34,34,37],[225,220,231]);
  const figures=flowFigures(canvas,{...base,gutter:150,blocks});
  assert.equal(figures.length,1);
  assert.equal(figures[0].before,1);
  assert.ok(figures[0].x<20&&figures[0].end>280);
});

test('a tightly spaced, uncaptained photo uses normalized PDF.js corners',()=>{
  const blocks=[block(25,80),block(101,280)];
  const canvas=original([[30,82,60,99]]);
  const points=new Float32Array([.1,.2,.1,.25,.21,.2]);
  assert.deepEqual(flowFigures(canvas,{...base,blocks}),[]);
  const [f]=flowFigures(canvas,{...base,blocks},points);
  assert.equal(f.before,1);
  assert.equal(f.top,80);
  assert.ok(f.bottom>=100&&f.bottom<=101&&f.end>=63);
});

test('reject page scans, rotated text, blank paper and punctuation in a gap',()=>{
  const meta={...base,blocks:[block(25,80),block(160,280)]};
  const canvas=original([[30,82,150,145]]);
  assert.deepEqual(flowFigures(canvas,meta,[0,0,0,1,1,0]),[]);
  assert.deepEqual(flowFigures(canvas,{...meta,turn:1}),[]);
  assert.deepEqual(flowFigures(original([]),meta),[]);
  assert.deepEqual(flowFigures(original([[65,90,68,94],[50,111,130,112]]),meta),[]);
});

test('wide photos remain whole with unpainted rows and a white gutter',()=>{
  const blocks=[block(20,75),block(210,315,1),block(210,325,2)];
  const canvas=original([[40,80,120,105],[180,172,260,195]]);
  const figures=flowFigures(canvas,{...base,gutter:150,blocks},[.1,.2,.1,.5,.9,.2]);
  assert.equal(figures.length,1);
  assert.equal(figures[0].before,1);
  assert.ok(figures[0].x<=30&&figures[0].end>=270);
});

test('a left-column figure below its final paragraph comes before the right column',()=>{
  const blocks=[block(42,225,1),block(41,343,2),block(375,387)];
  const canvas=original([[16,243,115,340],[175,48,279,310]]);
  const figures=flowFigures(canvas,{...base,gutter:150,blocks});
  assert.equal(figures.length,1);
  assert.equal(figures[0].before,1);
});

test('a short embedded label does not cut a photo or remove selectable text',()=>{
  const label={...block(126,134,0,'small'),text:'Estuary',size:8,x:92,end:125};
  const blocks=[block(25,80),label,block(180,192,0,'caption')];
  const canvas=original([[30,86,270,174]]);
  const points=new Float32Array([.1,.215,.1,.435,.9,.215]);
  const figures=flowFigures(canvas,{...base,blocks},points);
  assert.equal(figures.length,1);
  assert.ok(figures[0].top<=86&&figures[0].bottom>=174);
  assert.equal(figures[0].before,2);
  assert.equal(blocks[1].text,'Estuary');
  const prose={...label,text:'Prose over a background',top:103,bottom:146};
  assert.deepEqual(flowFigures(canvas,{...base,blocks:[blocks[0],prose,blocks[2]]},points),[]);
});
