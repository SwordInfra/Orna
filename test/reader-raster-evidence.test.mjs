import test from 'node:test';
import assert from 'node:assert/strict';
import {captureSmallTextSource,measureSmallText,smallTextCrop} from './reader-raster-evidence.mjs';

test('captures the exact source crop over multiple color-mapping strips, before pixels are edited',()=>{
  const canvas={width:612,height:792},sources=new WeakMap(),{w,h}=smallTextCrop(canvas);
  for(const y of [0,100,200,300]){
    const image={height:100,data:new Uint8ClampedArray(canvas.width*100*4).fill(y===100?42:99)};
    captureSmallTextSource(sources,canvas,image,y);
    image.data.fill(0);
  }
  const source=sources.get(canvas);
  assert.equal(source.rows,h);
  assert.equal(source.data.length,w*h*4);
  assert.ok(source.data.slice(0,8*w*4).every(v=>v===42));
  assert.ok(source.data.slice(8*w*4).every(v=>v===99));
  assert.equal(sources.get({width:612,height:792}),undefined);
});

test('strict coverage evidence compares the same raster; rejects color or compositor damage',()=>{
  const fg=[25,40,27],bg=[229,239,223];
  const source=Uint8ClampedArray.from([0,0,0,255,64,64,64,255,128,128,128,255,255,255,255,255]);
  const themed=source.map((v,i)=>i%4===3?v:Math.round(fg[i%4]+(bg[i%4]-fg[i%4])*v/255));
  const evidence=measureSmallText(themed,themed,source,fg,bg);
  assert.equal(evidence.maxColorError,0);
  assert.ok(evidence.coverageError<=1);
  assert.equal(evidence.meanDifference,0);
  assert.equal(evidence.darkRatio,1);
  const shifted=themed.slice();shifted.set(themed.slice(4,8),0);
  assert.ok(measureSmallText(shifted,shifted,source,fg,bg).maxColorError>1);
  assert.ok(measureSmallText(shifted,themed,source,fg,bg).meanDifference>0);
});
