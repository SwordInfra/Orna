import test from 'node:test';
import assert from 'node:assert/strict';
import {readerViewFixture as fixture} from './reader-view-fixture.mjs';

test('only deliberate jumps add return points, and returning is a deliberate page report',async t=>{
  const reports=[];
  const f=await fixture(t,{initialPage:3,onPage:(n,change)=>reports.push([n,change?.fromJump])});
  const back=f.el('reading-back');
  for(const n of [0,1.5,101,NaN,3])await f.jump(n);
  f.el('next').onclick();
  await f.settle();
  f.el('previous').onclick();
  await f.settle();
  assert.ok(back.disabled);
  f.el('scroller').scrollTop+=119;
  await f.refresh();
  assert.ok(back.disabled);
  const offset=f.el('scroller').scrollTop;
  await f.jump(3);
  await f.jump(27);
  await f.jump(48);
  for(const page of [27,3,3]){
    assert.equal(back.disabled,false);
    back.onclick();
    await f.settle();
    assert.deepEqual(reports.at(-1),[page,true]);
    assert.equal(f.el('page-number').value,String(page));
  }
  assert.ok(back.disabled);
  assert.equal(f.el('scroller').scrollTop,offset);
  assert.deepEqual(reports.slice(-3),[[27,true],[3,true],[3,true]]);
});

test('a return after zoom restores the point within a tall, horizontally panned page',async t=>{
  const f=await fixture(t,{initialPage:5,width:1200,height:2600});
  const scroll=f.el('scroller'),page=f.el('fragment').children[4];
  for(let i=0;i<4;i++)f.el('zoom-in').onclick();
  await f.settle();
  scroll.scrollTop+=575;
  scroll.scrollLeft=310;
  await f.refresh();
  const before=page.getBoundingClientRect();
  await f.jump(64);
  f.el('zoom-in').onclick();
  await f.settle();
  f.el('reading-back').onclick();
  await f.settle();
  const after=page.getBoundingClientRect(),center=scroll.clientWidth/2;
  assert.equal(f.el('page-number').value,'5');
  assert.ok(Math.abs(after.top-before.top*after.height/before.height)<2);
  assert.ok(Math.abs(after.left-center-(before.left-center)*after.width/before.width)<2);
});

test('zooming out while away keeps the original page in view near its lower edge',async t=>{
  const f=await fixture(t,{initialPage:5,height:3200});
  const scroll=f.el('scroller'),page=f.el('fragment').children[4];
  scroll.scrollTop+=page.getBoundingClientRect().height-840;
  await f.refresh();
  assert.equal(f.el('page-number').value,'5');
  await f.jump(20);
  for(let i=0;i<12;i++)f.el('zoom-out').onclick();
  await f.settle();
  f.el('reading-back').onclick();
  await f.settle();
  assert.equal(f.el('page-number').value,'5');
  assert.ok(page.getBoundingClientRect().bottom>=Math.min(scroll.clientHeight,page.getBoundingClientRect().height)-1);
});

test('a scrub remembers its starting page once, even when the first input did not move',async t=>{
  const f=await fixture(t,{initialPage:7});
  f.scrub(12);
  f.scrub(7);
  f.endScrub();
  assert.ok(f.el('reading-back').disabled);
  f.scrub(7);
  f.scrub(12);
  f.scrub(31);
  f.endScrub();
  await f.settle();
  f.el('reading-back').onclick();
  await f.settle();
  assert.equal(f.el('page-number').value,'7');
  assert.ok(f.el('reading-back').disabled);
  await f.jump(23);
  f.close();
  assert.ok(f.el('reading-back').disabled);
});

test('history is bounded and back never pushes a new destination',async t=>{
  const f=await fixture(t);
  for(let n=2;n<=55;n++)await f.jump(n);
  const back=f.el('reading-back');
  for(let n=54;n>=5;n--){
    back.onclick();
    assert.equal(f.el('page-number').value,String(n));
  }
  await f.settle();
  assert.ok(back.disabled);
});
