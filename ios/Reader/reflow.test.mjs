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
    [run('\uFFFD',35,650,10)],[run('\uE001',35,650,10)],
    [{...plain,dir:'ttb'}],[{...plain,width:NaN}],
    [plain,{...plain,str:'An overlapping but distinct text layer.'}],
    [plain,run('Another segment with no reliable ordering.',315,700,220)],
    ...[2,3].map(count=>[0,1,2,3].flatMap(i=>Array.from({length:count},(_,j)=>
      run('Cell '+i+j,40+180*j,700-15*i,58)))),
  ])assert.deepEqual(reflowPage(items,page),[]);
  assert.deepEqual(reflowPage([plain],{...page,rotation:90}),[plain.str]);
});

test('physical baselines keep their order in each rotation with a nonzero crop origin',()=>{
  for(const [rotation,a,b,x,y] of [[0,10,0,60,760],[90,0,10,60,80],
    [180,-10,0,560,80],[270,0,-10,560,760]]){
    const line=(str,i)=>({...run(str,0,0,55),transform:[a,b,-b,a,x+1.5*i*b,y-1.5*i*a]});
    const box={viewBox:[20,40,600,800],rotation};
    assert.deepEqual(reflowPage([line('清晨。',1),line('山间',0)],box),['山间清晨。']);
  }
});

test('ignore only local defects and report omissions without a minimum text length',()=>{
  const text=run('序',50,740,14),meta={};
  const second=run('第一章',50,680,30);
  for(const noise of [
    [run('\uFFFD',35,650,10)],[run('\uE001',35,650,10)],
    [run('Clipped',590,640,50)],[{...text,width:NaN}],[{...text,dir:'ttb'}],
    [{...text,transform:[0,10,-10,0,30,140]}],
    [run('layer A',50,590,42),run('layer B',50,590,42)]
  ]){
    assert.deepEqual(reflowPage([text,...noise,second],page,meta),['序','第一章']);
    assert.equal(meta.reason,'partial');
  }
  assert.deepEqual(reflowPage([run('中\uE001文',35,650,35)],page,meta),['中\uFFFD文']);
  assert.equal(meta.reason,'partial');
  assert.deepEqual(reflowPage([text],page,meta),['序']);
  assert.equal(meta.reason,undefined);
  assert.deepEqual(reflowPage([run('2026',220,410,48)],page,meta),['2026']);
  assert.deepEqual(reflowPage([...Array(20002).fill({type:'endMarkedContent'}),text],page),['序']);
  assert.deepEqual(reflowPage([run('x'.repeat(160001),40,722,500)],page,meta),[]);
  assert.equal(meta.reason,'dense');
});

test('a short paragraph and exact overprints survive, with distinct fallback reasons',()=>{
  const short=run('这是独立的一段文字。',40,700,100),meta={};
  assert.deepEqual(reflowPage([short,{...short}],page,meta),[short.str]);
  assert.deepEqual(reflowPage([run('Read this.',40,700,50)],page,meta),['Read this.']);
  for(const [items,reason] of [
    [[{str:' '},{type:'beginMarkedContent'}],'empty'],
    [[run('Page 42',40,40,35)],'noBody'],
    [[run('第 1 页',40,40,35)],'noBody'],
    [[run('42',304,29,17)],'noBody'],
    [[short,{...short,str:'另一段覆盖上面的文字。'}],'layout'],
  ]){
    assert.deepEqual(reflowPage(items,page,meta),[]);
    assert.equal(meta.reason,reason);
  }
  assert.deepEqual(reflowPage([short],page,meta),[short.str]);
  assert.deepEqual(reflowPage([short,{...short,transform:[10,0,0,10,41,700]}],page,meta),[short.str]);
  assert.equal(meta.reason,undefined);
});

test('isolated margin page numbers do not turn the text below into a table',()=>{
  const prose=run('A complete paragraph from the middle of a page.',40,670,440);
  const head=[run('Section one',40,790,76),run('42',535,790,12)];
  const foot=[run('第 42 页',40,40,45),run('Example',510,40,47)];
  assert.deepEqual(reflowPage([...head,prose,...foot],page),['Section one 42',prose.str,'第 42 页 Example']);
  const meta={};
  assert.deepEqual(reflowPage([head[0],{...head[1],str:'B'},prose],page,meta),[prose.str]);
  assert.equal(meta.reason,'partial');
});

test('a grid does not swallow a single-column paragraph before or after it',()=>{
  const meta={},a=run('Here are the results',40,752,420),b=run('for the following year.',40,620,440);
  const cells=[0,1,2,3].flatMap(i=>[50,210,410].map(x=>run('Cell '+i,x,731-i*14,66)));
  assert.deepEqual(reflowPage([a,...cells,b],page,meta),[a.str,b.str]);
  assert.equal(meta.reason,'partial');
  const pair=cells.filter(l=>l.transform[4]!==210);
  assert.deepEqual(reflowPage([a,...pair,b],page,meta),[a.str,b.str]);
  assert.equal(meta.reason,'partial');
});

function article(){
  const items=[];
  for(let i=0;i<10;i++){
    items.push(run('The right side continues the discussion '+i+'.',320,690-i*14-3,222));
    items.push(run('The left side begins the discussion '+i+'.',45,690-i*14,222));
  }
  return items;
}

test('article title, author blocks, abstract and staggered columns stay ordered around graphics',()=>{
  const body=article(),meta={};
  const items=[
    run('A title across both columns',170,802,255,18),
    run('Author One',94,774,92,12),run('Author Two',251,774,92,12),run('Author Three',409,774,92,12),
    run('Campus A',100,759,80),run('Campus B',257,759,80),run('Campus C',415,759,80),
    run('Abstract',45,715,60,13),
    {...run('Axis',430,720,25,6),transform:[0,6,-6,0,430,720]},
    run('Tick',380,722,20,6),...body,
    run('Cell A',45,510,50),run('Cell B',145,510,50),run('Cell C',220,510,45),
    run('1',45,498,15),run('2',145,498,15),run('3',220,498,15),
    run('First caption',320,510,104),run('Second caption',430,510,112),
    run('label one',320,497,50),run('label two',430,497,55),
    run('New section',45,460,80,13),run('After the table, the article resumes here.',45,440,220),
    run('27',290,32,15)
  ];
  const result=reflowPage(items.reverse(),page,meta);
  assert.equal(meta.heading,true);
  assert.equal(meta.reason,'partial');
  assert.equal(result.join(' '),[
    'A title across both columns','Author One Campus A','Author Two Campus B','Author Three Campus C',
    'Abstract',...body.filter(t=>t.transform[4]<300).map(t=>t.str),
    'New section','After the table, the article resumes here.',
    ...body.filter(t=>t.transform[4]>300).map(t=>t.str),'27'
  ].join(' '));
});

test('preserve prose either side of a stacked fraction and never join across the gap',()=>{
  const meta={};
  const items=[...article(),run('The next value is',45,510,80),run('top',130,514,28,8),
    run('base',132,507,24,8),run('followed by more text.',163,510,105)];
  const result=reflowPage(items,page,meta);
  assert.equal(meta.reason,'partial');
  assert.ok(result.includes('The next value is'));
  assert.ok(result.includes('followed by more text.'));
  assert.doesNotMatch(result.join(' '),/top|base/);
});

test('references retain hanging indents and justified text as a single entry',()=>{
  const meta={};
  const items=[...article(),run('[1] First work with a long title and text',45,510,222),
    run('the complete',62,496,84),run('reference.',159,496,108),
    run('[2] Second work with a long title.',45,482,222)];
  const result=reflowPage(items,page,meta);
  assert.equal(meta.reason,undefined);
  assert.ok(result.includes('[1] First work with a long title and text the complete reference.'));
  assert.ok(result.includes('[2] Second work with a long title.'));
});

test('a separate spanning heading restarts the left column below it',()=>{
  const body=article();
  const heading=run('Part Two',205,500,195,18);
  const rest=body.map(t=>({...t,str:'Next '+t.str,transform:t.transform.map((v,i)=>i===5?v-230:v)}));
  const parts=reflowPage([...body,heading,...rest],page).join(' ').split('Part Two');
  assert.equal(parts.length,2);
  for(const [i,part] of parts.entries()){
    assert.equal(part.trim(),[body,rest][i].sort((a,b)=>a.transform[4]-b.transform[4]).map(t=>t.str).join(' '));
  }
});

test('a conflicting overprint or a large grid leaves the rest of the article readable with a notice',()=>{
  const items=article();
  const grid=Array.from({length:35},(_,i)=>[45,160,320,435].map(x=>
    run('substantial cell text '+i,x,525-12*i,95))).flat();
  for(const extra of [[run('Spanning both halves',180,636,238)],grid]){
    const meta={};
    const body=reflowPage([...items,...extra],page,meta).join(' ');
    assert.equal(meta.reason,'partial');
    assert.doesNotMatch(body,/substantial cell text|Spanning both halves/);
    const expected=items.filter(t=>extra===grid||t.str!=='The left side begins the discussion 4.');
    assert.equal(body,expected.sort((a,b)=>a.transform[4]-b.transform[4]).map(t=>t.str).join(' '));
  }
  assert.deepEqual(reflowPage(grid,page),[]);
});

test('reflow retains typography, coordinates, run-in headings and the exact plain text',()=>{
  const meta={};
  const line=(text,y,width,size=10,fontName='body',x=50)=>({...run(text,x,y,width,size),fontName});
  const items=[
    line('A research paper',752,170,18,'display'),
    line('ABSTRACT',720,75,12,'display'),
    line('Figure 1 shows a trend which we can',700,235),
    line('observe over time.',686,223),
    line('Findings.',672,45,10,'emphasis'),line('No change in the controls.',672,177,10,'body',98),
    line('Details',658,45,10,'emphasis'),
    line('Another paragraph follows here.',644,230),
    line('Figure 1: Changes in the experimental',608,231,10,'display'),
    line('group over time.',594,110,10,'display'),
    line('Back to the discussion.',580,172),
    line('Note printed in smaller type.',567,90,8)
  ];
  const text=reflowPage(items,{viewBox:[10,20,610,820]},meta);
  assert.deepEqual(text,meta.blocks.map(b=>b.text));
  assert.deepEqual(meta.blocks.map(b=>b.kind),['title','heading','text','text','subhead','text','caption','text','small']);
  assert.deepEqual(meta.blocks.map(b=>b.size),[18,12,10,10,10,10,10,10,8]);
  assert.equal(meta.blocks[3].lead,'Findings.');
  assert.equal(text[3],'Findings. No change in the controls.');
  assert.equal(text[6],'Figure 1: Changes in the experimental group over time.');
  assert.equal(meta.bodySize,10);
  assert.deepEqual([meta.pageWidth,meta.pageHeight,meta.turn],[600,800,0]);
  assert.deepEqual(meta.blocks[2],{
    text:'Figure 1 shows a trend which we can observe over time.',x:40,end:275,top:111.5,bottom:136.3,
    size:10,kind:'text',side:0
  });
});

test('type changes inside body lines and mentions of figures do not create headings or captions',()=>{
  const items=[
    {...run('The first line introduces the next concept.',50,720,240),fontName:'body'},
    {...run('emphasized across a complete line of text',50,706,240),fontName:'italic'},
    {...run('Figure 2 shows the result.',50,692,184),fontName:'body'}
  ];
  const meta={};
  assert.deepEqual(reflowPage(items,page,meta),[items.map(item=>item.str).join(' ')]);
  assert.equal(meta.blocks[0].kind,'text');
  assert.equal(meta.blocks[0].lead,undefined);
});

test('upright metadata follows physical text rotation and clears on unsupported pages',()=>{
  const meta={};
  const item={...run('章节',0,0,20),transform:[0,10,-10,0,60,80]};
  assert.deepEqual(reflowPage([item],{viewBox:[20,40,600,800]},meta),['章节']);
  assert.deepEqual([meta.pageWidth,meta.pageHeight,meta.turn],[760,580,1]);
  assert.deepEqual([meta.blocks[0].x,meta.blocks[0].top,meta.blocks[0].bottom],[40,31.5,42.3]);
  reflowPage([],page,meta);
  assert.deepEqual(meta,{reason:'empty'});
});

test('years and italic journal names in hanging references stay with their entry',()=>{
  const meta={};
  const items=[
    {...run('[5] The first set of authors and their work.',40,740,208),fontName:'body'},
    {...run('2021. The rest of the work. Proc. VLDB',55,726,193),fontName:'body'},
    {...run('Endow.',55,712,32),fontName:'italic'},
    {...run('14, 11 (2021), 2216–2229.',89,712,135),fontName:'body'},
    {...run('[6] The next entry starts here.',40,698,180),fontName:'body'}
  ];
  assert.deepEqual(reflowPage(items,page,meta),[items.slice(0,-1).map(i=>i.str).join(' '),items[4].str]);
  assert.ok(meta.blocks.every(b=>!b.lead));
});
