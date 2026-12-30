import test from 'node:test';
import assert from 'node:assert/strict';
import {readerViewFixture as fixture} from './reader-view-fixture.mjs';
import {readerVisibleRects,READER_MAX_ACTIVE_PAGES,READER_MAX_CANVAS_PIXELS} from '../src/reader/model.mjs';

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

test('opening render starts before placeholder layout and a jump cancels it',async t=>{
  const f=await fixture(t,{initialPage:7,slowPage:7});
  assert.deepEqual(f.draws,[{page:7,slots:0}]);
  assert.deepEqual(f.painted(),[]);
  await f.jump(80);
  assert.deepEqual(f.cancelled,[7]);
  assert.deepEqual(f.painted(),[79,80,81]);
  assert.deepEqual(f.changes,[80]);
});

test('closing while the opening canvas is pending discards it without reporting progress',async t=>{
  const f=await fixture(t,{initialPage:7,slowPage:7});
  f.close();
  await f.settle();
  assert.deepEqual(f.cancelled,[7]);
  assert.deepEqual(f.painted(),[]);
  assert.deepEqual(f.changes,[]);
});

test('short pages wait for layout to establish the shared raster budget',async t=>{
  const f=await fixture(t,{width:12000,height:800,dpr:16});
  assert.deepEqual(f.draws[0],{page:1,slots:100});
  assert.ok(f.painted().length>READER_MAX_ACTIVE_PAGES);
  assert.ok(f.peak()<=READER_MAX_CANVAS_PIXELS*READER_MAX_ACTIVE_PAGES);
});
