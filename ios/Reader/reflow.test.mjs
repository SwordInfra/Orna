import test from 'node:test';
import assert from 'node:assert/strict';
import {reflowPage} from './reflow.mjs';

const page={width:595,height:842,rotation:0};
function run(str,x,y,width,size=10){
  return {str,transform:[size,0,0,size,x,y],width,height:size,dir:'ltr'};
}

test('font fragments, PDF spaces, wrapped words and paragraphs survive reflow',()=>{
  const items=[
    run('New',40,700,18),run('s',58,700,5),{str:' '},run('from',63,700,21),
    run('the',87,700,16),run('city',106,700,17),run(':',123,700,3),run('well-',128,700,26),
    run('known local stories.',40,686,91),
    run('Indented paragraph',60,672,92),
    run('continues on this line.',40,658,113),
    run('Next paragraph after a gap.',40,626,122),
  ];
  assert.deepEqual(reflowPage(items,page),[
    'News from the city: well-known local stories.',
    'Indented paragraph continues on this line.',
    'Next paragraph after a gap.'
  ]);
});

test('continuous CJK, punctuation, Latin words, heading and shifted crop box',()=>{
  const items=[
    run('从书架出发',55,722,80,16),
    run('在阅读器中，',55,700,60),run('这段中文',115,700,40),
    run('换行时不应被',55,685,60),run('插入空格。',115,685,50),
    run('阅读 PDF 文档也很方便。',55,650,109)
  ];
  const meta={};
  assert.deepEqual(reflowPage(items,{...page,viewBox:[15,10,610,852]},meta),[
    '从书架出发','在阅读器中，这段中文换行时不应被插入空格。','阅读 PDF 文档也很方便。'
  ]);
  assert.equal(meta.heading,true);
});

test('two columns read down, then across, even with staggered baselines and a full-width heading',()=>{
  for(const offset of [0,4,10]){
    const step=offset===10?20:15;
    const items=[run('An article title',175,750,250,16)];
    for(let i=0;i<3;i++){
      items.push(run('Right-hand body '+i,320,700-i*step-offset,210),run('Left-hand body '+i,40,700-i*step,210));
    }
    assert.equal(reflowPage(items,page).join(' '),[
      'An article title','Left-hand body 0 Left-hand body 1 Left-hand body 2',
      'Right-hand body 0 Right-hand body 1 Right-hand body 2'
    ].join(' '));
  }
});

test('scans, page numbers, unreadable glyphs and ambiguous layouts stay in the original view',()=>{
  const plain=run('A passage long enough to be readable.',35,700,200);
  for(const items of [
    [],[{type:'beginMarkedContent'},run('Page 123',20,20,40)],
    [plain,run('\uFFFD',35,650,10)],[plain,run('\uE001',35,650,10)],
    [plain,{...plain,dir:'ttb'}],[plain,{...plain,transform:[0,10,-10,0,30,140]}],
    [plain,{...plain,width:NaN}],[plain,plain],
    [plain,run('Another segment with no reliable ordering.',315,700,220)],
    ...[2,3].map(count=>[0,1,2,3].flatMap(i=>Array.from({length:count},(_,j)=>
      run('Cell '+i+j,40+180*j,700-15*i,58)))),
  ])assert.deepEqual(reflowPage(items,page),[]);
  assert.deepEqual(reflowPage([plain],{...page,rotation:90}),[]);
});
