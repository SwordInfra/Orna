import assert from 'node:assert/strict';
import test from 'node:test';
import {fixturePdf} from './native-pdf-fixture.mjs';
import {readHighlights} from '../ios/Reader/annotations.mjs';
import {createHighlightIndex} from '../ios/Reader/highlight-index.mjs';

const mark=(n,...rects)=>({id:'00000000-0000-4000-8000-'+String(n).padStart(12,'0'),color:2,rects});
const run=(str,x,y,width=10)=>({str,dir:'ltr',width,transform:[10,0,0,10,x,y],fontName:'a'});
function page(...items){
  return {streamTextContent:()=>new ReadableStream({start(controller){
    controller.enqueue({items,styles:{a:{ascent:.8}}});
    controller.close();
  }})};
}
function setup(items,getPage,isActive){
  const abort=new AbortController(),pdf={numPages:20000,getPage,fingerprints:['aabbcc',null]};
  return {abort,pdf,...createHighlightIndex({pdf,items,isActive,signal:abort.signal})};
}
const first=mark(1,[3,10,38,30,48]),second=mark(2,[7,0,18,70,28]);

test('page lookup is lazy, stable for unordered multi-page selections and reprojects for every viewport',()=>{
  let loads=0;
  const both=mark(9,[9,10,20,40,50],[2,10,38,30,48],[2,20,64,45,74]);
  const index=setup([second,both,first,mark(10,[20001,10,30,20,40])],()=>{loads++;});
  assert.deepEqual(index.rows.map(({page,endPage})=>[page,endPage]),[[2,9],[3,3],[7,7]]);
  assert.deepEqual(index.locate(both.id),{id:both.id,page:2,box:null});
  const view=zoom=>({width:100*zoom,height:200*zoom,convertToViewportPoint:(x,y)=>[x*zoom,(200-y)*zoom]});
  for(const zoom of [1,3])assert.deepEqual(index.locate(both.id,{page:2,viewport:view(zoom)}).box,
    {left:20,top:63,width:25,height:5});
  const rotated={width:200,height:100,convertToViewportPoint:(x,y)=>[y,x]};
  assert.deepEqual(index.locate(first.id,{page:3,viewport:rotated}).box,{left:19,top:10,width:5,height:20});
  assert.equal(index.locate(first.id,{page:7,viewport:rotated}),null);
  assert.equal(index.locate(first.id,{page:3,viewport:{...rotated,width:1}}).box,null);
  assert.equal(loads,0);
});

test('one local stream supplies matching full runs and does not copy partial or adjacent text',async()=>{
  const cut=mark(3,[3,41,38,48,48]),turned=mark(4,[3,72,0,82,15]);
  const calls=[],cleaned=[];
  const index=setup([first,cut,turned],async n=>{
    calls.push(n);
    return {...page(run('标题',10,40),run('示例',20,40),run('not selected',40,40,40),
      {...run('rotated',80,0,15),transform:[0,10,-10,0,80,0]}),cleanup:()=>cleaned.push(n)};
  },()=>false);
  const results=await Promise.all(index.rows.map(row=>index.excerpt(row.id)));
  assert.deepEqual(results.find(r=>r?.id===first.id),{id:first.id,page:3,text:'标题示例'});
  assert.equal(await index.excerpt(cut.id),null);
  assert.equal((await index.excerpt(turned.id)).text,'rotated');
  assert.deepEqual(calls,[3]);
  assert.deepEqual(cleaned,[3]);
  index.abort.abort();
  assert.equal(await index.excerpt(first.id),null);
  assert.equal(index.locate(first.id),null);
});

test('at most two pages run concurrently, late replies remain attached to the requested IDs',async()=>{
  const third=mark(3,[8,0,18,70,28]),resolve=new Map();
  let cleanup=0;
  const index=setup([first,second,third],n=>new Promise(done=>resolve.set(n,done)),n=>n===3);
  const a=index.excerpt(first.id),b=index.excerpt(second.id),c=index.excerpt(third.id);
  assert.deepEqual([...resolve.keys()],[3,7]);
  resolve.get(7)(page(run('second',5,20)));
  assert.deepEqual(await b,{id:second.id,page:7,text:'second'});
  assert.ok(resolve.has(8));
  resolve.get(8)(page(run('third',5,20)));
  resolve.get(3)({...page(run('first',10,40)),cleanup:()=>cleanup++});
  assert.equal((await c).text,'third');
  assert.equal((await a).text,'first');
  assert.equal(cleanup,0);
});

test('a cancelled row leaves its shared read intact, document cancellation drops pending reads immediately',async()=>{
  const row=new AbortController();
  let finish;
  const index=setup([first,second],()=>new Promise(resolve=>{finish=resolve;}));
  const stale=index.excerpt(first.id,row.signal),current=index.excerpt(first.id);
  row.abort();
  assert.equal(await stale,null);
  finish(page(run('kept',10,40)));
  assert.equal((await current).text,'kept');
  const pending=index.excerpt(second.id);
  index.abort.abort();
  assert.equal(await pending,null);
  finish(page(run('discarded',5,20)));
  assert.equal(await index.excerpt(second.id),null);
});

test('a stalled stream is cancelled and an active reader page is never cleaned up',async()=>{
  let notify,cancelled=0,cleaned=0;
  const opened=new Promise(done=>{notify=done;});
  const index=setup([first],async()=>({
    streamTextContent:()=>new ReadableStream({pull(){notify();},cancel(){cancelled++;}}),
    cleanup(){cleaned++;}
  }),()=>true);
  const pending=index.excerpt(first.id);
  await opened;
  index.abort.abort();
  assert.equal(await pending,null);
  assert.equal(cancelled,1);
  assert.equal(cleaned,0);
});

test('long, blank and failed pages fall back to page numbers and never load the rest of the book',async()=>{
  let cancelled=0,loaded=0;
  const index=setup([first,second],async n=>{
    loaded++;
    if(n===7)throw Error('broken page');
    return {streamTextContent:()=>new ReadableStream({
      pull(controller){controller.enqueue({items:[run('x'.repeat(32769),10,40)]});},
      cancel(){cancelled++;}
    })};
  });
  assert.equal(await index.excerpt(first.id),null);
  assert.equal(await index.excerpt(second.id),null);
  assert.equal(index.locate(second.id).page,7);
  assert.equal(cancelled,1);
  assert.equal(loaded,2);
  const empty=setup([first],async()=>page());
  assert.equal(await empty.excerpt(first.id),null);
});

test('a replaced PDF drops pending and queued results and Unicode excerpts stay bounded',async()=>{
  const texts=setup([first],async()=>page(run('𠀀'.repeat(1024),10,40)));
  assert.equal((await texts.excerpt(first.id)).text,'𠀀'.repeat(96));
  const marks=Array.from({length:12},(_,i)=>mark(i+1,[i+1,0,18,70,28]));
  let reads=0;
  const index=setup(marks,async()=>{reads++;return page(run('old',5,20));});
  const pending=marks.map(item=>index.excerpt(item.id));
  index.pdf.fingerprints=['changed',null];
  assert.deepEqual(await Promise.all(pending),Array(12).fill(null));
  assert.equal(reads,2);
});

test('a real PDF retains its plugin highlight and excerpt across rotation, zoom and close',async t=>{
  const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
  const bytes=new Uint8Array(fixturePdf('Orna',{pages:2})),byteLength=bytes.length;
  const task=getDocument({data:bytes,useSystemFonts:true}),abort=new AbortController();
  t.after(async()=>{abort.abort();await task.destroy();});
  const pdf=await task.promise,page=await pdf.getPage(2);
  const item=mark(1,[2,80,694,275,723]);
  const result=await readHighlights({pdf,byteLength,signal:abort.signal,send:async(type,{identity})=>{
    assert.equal(type,'annotations');
    assert.deepEqual(JSON.parse(identity),[pdf.fingerprints,byteLength]);
    const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(identity));
    return JSON.stringify({version:1,fingerprint:Buffer.from(hash).toString('hex'),items:[item]});
  }});
  const index=createHighlightIndex({pdf,items:result.items,signal:abort.signal});
  assert.deepEqual(await index.excerpt(item.id),{id:item.id,page:2,text:'Orna page 2'});
  const box=(rotation,scale)=>index.locate(item.id,{page:2,viewport:page.getViewport({rotation,scale})}).box;
  for(const angle of [0,90,180,270])assert.deepEqual(box(angle,2),box(angle,1));
  assert.notDeepEqual(box(90,1),box(0,1));
  abort.abort();
  assert.equal(index.locate(item.id),null);
  assert.equal(await index.excerpt(item.id),null);
});
