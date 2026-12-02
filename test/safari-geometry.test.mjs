import test from 'node:test';
import assert from 'node:assert/strict';
import {buildGeometry,locatePage,pageScrollTarget,estimateHeight} from '../src/browser/safari-geometry.mjs';

const letter={w:612,h:792};
test('reproduces the 17-page Safari 26.3.1 experiment and pads height for outer scrolling',()=>{
  const m=buildGeometry(Array.from({length:17},()=>letter),1.2);
  assert.ok(Math.abs(m.total-16507.2)<0.001);
  assert.equal(estimateHeight(m),16607);
  for(const [page,y] of [[3,1965.2],[5,3904.4],[8,6813.2],[15,13600.4]]){
    // Original probe used 16516px; verify exact historical coordinates.
    const target=pageScrollTarget(m,page,{height:16516,top:0,viewport:799});
    assert.ok(Math.abs(target-y)<0.001);
    assert.equal(locatePage(m,target+399.5-(16516-m.total)/2).page,page);
  }
});
test('mixed sizes use a prefix index, gap midpoint and clamped page offsets',()=>{
  const m=buildGeometry([{w:600,h:800},{w:800,h:600},{w:300,h:900}],1);
  assert.equal(m.uniform,false);
  assert.equal(locatePage(m,0).page,1);
  assert.equal(locatePage(m,826).page,2);
  assert.equal(locatePage(m,1e6).page,3);
  assert.equal(locatePage(m,m.starts[1]+300).offset,0.5);
  assert.equal(pageScrollTarget(m,2,{height:m.total,top:0,viewport:400,offset:0.5,anchor:'center'}),m.starts[1]+100);
});
test('10000 pages and invalid or excessive layouts',()=>{
  const m=buildGeometry(Array.from({length:10000},()=>letter),1.2);
  assert.equal(m.uniform,true);
  assert.equal(locatePage(m,m.starts[9999]).page,10000);
  assert.throws(()=>estimateHeight(buildGeometry([{w:1,h:1e8}],1)));
  for(const pages of [[],[{w:NaN,h:4}],[{w:1,h:0}]])assert.throws(()=>buildGeometry(pages,1));
  assert.throws(()=>pageScrollTarget(m,10001,{height:m.total,top:0,viewport:799}));
});
