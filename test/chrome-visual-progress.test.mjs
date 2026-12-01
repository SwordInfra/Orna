import test from 'node:test';
import {fixtureStorage} from './record-storage-fixture.mjs';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {inflateSync} from 'node:zlib';
import {recognizeChromePage} from '../src/browser/chrome-visual-progress.mjs';
const fixtures=JSON.parse(readFileSync(new URL('./fixtures/chrome-toolbar/held-out.json',import.meta.url)));
function image(f){
  const gray=inflateSync(Buffer.from(f.gray,'base64'));
  const data=new Uint8ClampedArray(gray.length*4);
  for(let i=0;i<gray.length;i++){data[i*4]=data[i*4+1]=data[i*4+2]=gray[i];data[i*4+3]=255;}
  return {width:f.width,height:f.height,data};
}
test('recognize all held-out genuine Chrome toolbar fixtures',()=>{
  for(const f of fixtures)assert.deepEqual(recognizeChromePage(image(f)),{page:f.page,total:12},'page '+f.page);
});
test('blank, incomplete and ordinary webpage images fail closed',()=>{
  const f=image(fixtures[0]);
  assert.equal(recognizeChromePage({...f,data:new Uint8ClampedArray(f.data.length)}),null);
  assert.equal(recognizeChromePage({...f,height:20}),null);
  f.data.fill(255);assert.equal(recognizeChromePage(f),null);
});

import {applyVisualPage,matchVisualBook,createChromeVisualProgress,VISUAL_SESSIONS} from '../src/browser/chrome-visual-progress.mjs';
const tracked={id:'a',url:'https://example.org/book.pdf',kind:'pdf',type:'online',tracked:true};
test('cloud revision guard requires a new observed page and preserves backward reading',()=>{
  const b={...tracked,progress:{version:2,page:10,updatedAt:100},nativeProgressRestore:'pending'};
  const baseline=applyVisualPage(b,4,null,200);
  assert.equal(baseline.book,b);
  assert.equal(applyVisualPage(b,4,baseline.observation,201).book,b);
  const next=applyVisualPage(b,3,baseline.observation,202);
  assert.equal(next.book.progress.page,3);
  assert.equal(next.book.nativeProgressRestore,undefined);
  assert.equal(applyVisualPage({...b,progress:{version:2,page:12,updatedAt:300}},3,baseline.observation,301).book.progress.page,12);
});
test('only explicitly tracked complete PDF URLs match',()=>{
  const tab={id:1,windowId:1,url:tracked.url+'#page=3',status:'complete'};
  assert.equal(matchVisualBook([tracked],tab),tracked);
  assert.equal(matchVisualBook([tracked],{...tab,pendingUrl:tracked.url}),null);
  assert.equal(matchVisualBook([{...tracked,kind:'web'}],tab),null);
});
test('opt-in, foreground identity and revocation gate capture',async()=>{
  let tab={id:1,windowId:1,url:tracked.url,status:'complete'};
  let books=[tracked],sessions={},calls=0,focused=true,idle='active',page=7,changed=0,permitted=true;
  const api={
    storage:{session:{get:async()=>({[VISUAL_SESSIONS]:sessions}),set:async v=>{sessions=v[VISUAL_SESSIONS];}},local:fixtureStorage({get books(){return books;},set books(value){books=value;}})},
    permissions:{contains:async()=>permitted},
    windows:{getLastFocused:async()=>({id:1,focused})},idle:{queryState:async()=>idle},
    tabs:{get:async()=>tab,query:async()=>[tab]}
  };
  const controller=createChromeVisualProgress(api,{capture:async()=>{calls++;return {page:{page,total:12},metrics:{}};},onChanged:()=>changed++});
  await controller.sample();assert.equal(calls,0);
  await controller.start(1,tab.url);assert.equal(books[0].progress.page,7);
  page=8;await controller.sample();assert.equal(books[0].progress.page,8);
  focused=false;await controller.sample();assert.equal(calls,2);
  focused=true;idle='idle';await controller.sample();assert.equal(calls,2);
  idle='active';tab={...tab,url:tracked.url+'?other'};await controller.sample();assert.equal(calls,2);
  permitted=false;tab={...tab,url:tracked.url};await controller.sample();assert.equal(calls,2);assert.deepEqual(sessions,{});
  await assert.rejects(controller.start(1,tab.url),/授权/);
  await controller.stop(1);tab={...tab,url:tracked.url};await controller.sample();assert.equal(calls,2);assert.equal(changed,2);
});

test('registration uses the explicit active PDF tab even while the popup owns focus',async()=>{
  const tab={id:9,windowId:2,url:tracked.url,status:'complete',active:true};
  let focused=false,sessions={},books=[tracked],captures=0;
  const api={
    storage:{session:{get:async()=>({[VISUAL_SESSIONS]:sessions}),set:async v=>{sessions=v[VISUAL_SESSIONS];}},local:fixtureStorage({get books(){return books;},set books(value){books=value;}})},
    permissions:{contains:async()=>true},
    windows:{getLastFocused:async()=>({id:2,focused})},idle:{queryState:async()=> 'active'},
    tabs:{get:async id=>id===tab.id?tab:undefined,query:async q=>q.windowId===2?[tab]:[]}
  };
  const controller=createChromeVisualProgress(api,{capture:async()=>{captures++;return {page:{page:4,total:12}};}});
  const result=await controller.start(tab.id,tab.url);
  assert.equal(result.enabled,true);assert.equal(captures,0);
  assert.equal(sessions[tab.id].bookId,tracked.id);
  focused=true;await controller.sample();assert.equal(books[0].progress.page,4);
});

test('recognizes alternate rasterization of total page digit 4 from real 14-page PDF',()=>{
  const f=image(fixtures.find(f=>f.page===7));
  const pixel=(x,y,v)=>{const i=(y*f.width+x)*4;f.data.fill(v,i,i+3);};
  for(let y=20;y<36;y++)for(let x=407;x<461;x++)pixel(x,y,60);
  const glyph=(x,y,mask)=>mask.forEach((row,j)=>[...row].forEach((v,i)=>{if(v==='1')pixel(x+i,y+j,241);}));
  glyph(410,22,["00001","00011","00010","00110","00110","00100","01100","01000","11000","11000"]);
  glyph(421,23,["0111","1111","0011","0011","0011","0011","0011","0011","0011"]);
  glyph(427,23,["00001100","00011100","00011100","00110100","01100100","01100100","11111111","00000100","00000100"]);
  assert.deepEqual(recognizeChromePage(f),{page:7,total:14});
});
