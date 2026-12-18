import test from 'node:test';
import assert from 'node:assert/strict';
import {mapReaderPixels,readerPageColorTables,applyReaderPageColors} from '../src/reader/colors.mjs';
import {READER_PALETTES} from '../src/reader/model.mjs';

test('all themed palettes preserve grayscale stroke coverage and alpha',()=>{
 for(const name of ['warm','green','night']){
  const {paper,pageInk}=READER_PALETTES[name];
  const tables=readerPageColorTables({background:paper,foreground:pageInk});
  const data=new Uint8ClampedArray(256*4);
  for(let i=0;i<256;i++)data.set([i,i,i,173],i*4);
  mapReaderPixels(data,tables);
  for(let c=0;c<3;c++){
   const fg=data[c],bg=data[1020+c];
   assert.ok(Math.abs(bg-fg)>=175);
   for(let i=0;i<256;i++){
    assert.ok(Math.abs((data[i*4+c]-fg)/(bg-fg)-i/255)<=.004);
    assert.equal(data[i*4+3],173);
   }
  }
 }
});
test('processes bounded strips instead of copying an entire page and checks cancellation',async()=>{
 const calls=[],controller=new AbortController();
 const canvas={width:2000,height:600,getContext:()=>({
  getImageData(x,y,w,h){calls.push([y,h]);return {data:new Uint8ClampedArray(w*h*4)};},
  putImageData(){}
 })};
 await applyReaderPageColors(canvas,{background:'#f5eedc',foreground:'#221d14'},{signal:controller.signal,yieldControl:async()=>{}});
 assert.equal(calls.reduce((sum,[,h])=>sum+h,0),600);
 assert.ok(calls.every(([,h])=>h<=128));
 let yields=0;
 await assert.rejects(applyReaderPageColors(canvas,{background:'#f5eedc',foreground:'#221d14'},{signal:controller.signal,yieldControl:async()=>{yields++;controller.abort(Error('cancel'));}}),/cancel/);
 assert.equal(yields,1);
});
