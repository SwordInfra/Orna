import test from 'node:test';
import assert from 'node:assert/strict';
import {reflowPage} from './reflow.mjs';

const page={width:600,height:840};
function item(str,x,y,width,size=10){
  return {str,width,height:size,transform:[size,0,0,size,x,840-y]};
}

function shortText(y){
  return [item('We went',38,y,43),item('uphill.',38,y+15,31),
    item('Then we',327,y+4,41),item('came home.',327,y+19,53)];
}

test('a two-line paragraph per side needs neither a minimum width nor a long word count',()=>{
  for(const body of [
    shortText(156),
    [item('雨停了，',40,155,40),item('云散了。',40,170,40),item('风起了，',322,155,40),item('天晴了。',322,170,40)]
  ]){
    const meta={};
    const text=reflowPage([...body].reverse(),page,meta);
    assert.equal(text.join('').replace(/\s/g,''),body.map(l=>l.str).join('').replace(/\s/g,''));
    assert.equal(meta.reason,undefined);
  }
});

test('a large chart above or below short columns stays in Original without leaking chart cells',()=>{
  const graph=Array.from({length:24},(_,i)=>[
    item('Label '+i,40,220+i*13,52,7),item('Axis '+i,255,220+i*13,90,7),
    item('Value '+i,375,220+i*13,65,7),item('Series '+i,466,220+i*13,65,7)
  ]).flat();
  for(const y of [127,650]){
    const meta={},body=shortText(y);
    const text=reflowPage([...graph,...body],page,meta);
    assert.equal(text.join(' '),body.map(l=>l.str).join(' '));
    assert.equal(meta.reason,'partial');
  }
});

test('a same-size key/value table across the gutter does not become two paragraphs',()=>{
  const body=shortText(127);
  const rows=Array.from({length:9},(_,i)=>[
    item('Cell '+i,38,335+i*14,52),item(String(i),325,335+i*14,30)
  ]).flat();
  const meta={};
  assert.equal(reflowPage([...body,...rows],page,meta).join(' '),body.map(l=>l.str).join(' '));
  assert.equal(meta.reason,'partial');
});

test('column evidence rejects synchronized key/value labels, numbered cells and dense grids',()=>{
  const row=(x,values)=>values.map((value,i)=>item(value,x,145+i*15,56));
  for(const items of [
    [...row(42,['Total cost','Unit price','Tax rate']),...row(324,['Low cost','Per unit','Per year'])],
    [...row(42,['城市','上海','杭州']),...row(324,['省份','上海','浙江'])],
    [...row(42,['Cell 1','Cell 2']),...row(324,['Cell 3','Cell 4'])],
    ...[3,4].map(count=>Array.from({length:count},(_,i)=>row(35+i*145,['A row','B row','C row'])).flat())
  ]){
    assert.deepEqual(reflowPage(items,page),[]);
  }
});

test('adjacent figure captions follow their own column even across a tight gap',()=>{
  const items=[...shortText(100),
    item('Figure 1. Snow',325,158,110),item('Figure 2. Rain',440,158,116),
    item('on the path.',325,171,60),item('by the lake.',440,171,68)];
  const result=reflowPage(items,page);
  assert.deepEqual(result.slice(-2),['Figure 1. Snow on the path.','Figure 2. Rain by the lake.']);
});

test('right-to-left prose starts in the right column with the same top-to-bottom order',()=>{
  const body=[item('في هذا',330,120,55),item('المكان.',330,135,52),
    item('ثم عدنا',40,122,55),item('إلى البيت.',40,137,60)];
  const result=reflowPage(body.map(l=>({...l,dir:'rtl'})),page);
  assert.equal(result.join(' '),body.map(l=>l.str).join(' '));
});

test('blocks identify the physical column, including both lines of adjacent captions',()=>{
  const items=[item('An article title',145,60,310,17),...shortText(100),
    item('Figure 1. Snow',325,158,110),item('Figure 2. Rain',440,158,116),
    item('on the path.',325,171,60),item('by the lake.',440,171,68)];
  const meta={};
  const text=reflowPage(items,page,meta);
  assert.equal(meta.gutter,300);
  assert.deepEqual(meta.blocks.map(b=>b.text),text);
  assert.deepEqual(meta.blocks.map(b=>b.side),[0,1,2,2,2]);
  for(const b of meta.blocks.slice(-2)){
    assert.equal(b.kind,'caption');
    assert.equal(b.bottom,173.3);
  }
  reflowPage([item('A different page.',40,145,73)],page,meta);
  assert.equal(meta.gutter,undefined);
  assert.equal(meta.blocks[0].side,0);
});

test('right-to-left reading order does not mirror physical column coordinates',()=>{
  const meta={};
  reflowPage(shortText(125).map(line=>({...line,dir:'rtl'})),page,meta);
  assert.deepEqual(meta.blocks.map(b=>b.side),[2,1]);
  assert.equal(meta.blocks[0].x,327);
  assert.equal(meta.blocks[1].x,38);
});

test('small figure captions retain their bounds without rescuing adjacent axis labels',()=>{
  const meta={};
  const items=[...shortText(100),item('label',335,157,40,7),item('Figure 1: A result',330,181,131,7)];
  const text=reflowPage(items,page,meta);
  assert.equal(text.at(-1),'Figure 1: A result');
  assert.equal(meta.blocks.at(-1).kind,'caption');
  assert.equal(meta.blocks.at(-1).side,2);
  assert.equal(meta.blocks.at(-1).size,7);
  assert.ok(!text.includes('label'));
});
