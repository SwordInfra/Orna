import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
import {installReaderSearch} from '../src/reader/search-ui.mjs';
import {searchPattern,searchPage,scanDocument} from '../src/reader/search.mjs';

test('CJK matches span fragments, empty runs, spaces and line breaks in the original text layer',()=>{
  const runs=['序连续','',' ', '阅\n读！连续阅读'];
  const {text,hits}=searchPage(runs,searchPattern(' 连续  阅读 '));
  assert.equal(text,'序连续阅读！连续阅读');
  assert.deepEqual(hits,[
    {offset:1,length:4,startItem:0,startOffset:1,endItem:3,endOffset:3},
    {offset:6,length:4,startItem:3,startOffset:4,endItem:3,endOffset:8},
  ]);
  assert.equal(searchPage(['连续，','阅读。','次章'],searchPattern('续，阅读。次')).hits.length,1);
  // A supplementary ideograph occupies two UTF-16 offsets in both a DOM
  // Range and the excerpt passed to the touch reader.
  const [hit]=searchPage(['前𠀀','文後'],searchPattern('𠀀文')).hits;
  assert.deepEqual(hit,{offset:1,length:3,startItem:0,startOffset:1,endItem:1,endOffset:1});
});

test('English run boundaries and whitespace normalize alike, preserving case and literal symbols',()=>{
  const runs=['İ Pair', '  WoRds   ...\nPAIR\twords!'];
  const pattern=searchPattern('  pair \n   WORDS ');
  const {text,hits}=searchPage(runs,pattern);
  assert.equal(text,'İ Pair WoRds ... PAIR words!');
  assert.deepEqual(hits.map(h=>text.slice(h.offset,h.offset+h.length)),['Pair WoRds','PAIR words']);
  assert.deepEqual(hits[0],{offset:2,length:10,startItem:0,startOffset:2,endItem:1,endOffset:7});
  assert.equal(hits[1].startOffset,14);
  assert.equal(hits[1].endOffset,24);
  assert.equal(searchPage(['pair','words'],pattern).hits.length,1);
  assert.equal(searchPage(['pairwords'],pattern).hits.length,0);
  assert.equal(searchPage(['[.*] plus [.*]'],searchPattern('[.*]')).hits.length,2);
  assert.equal(searchPattern(' \n\t'),null);
});

test('the first result is delivered before fetching the next page, reusing mounted text and cleaning cold pages',async()=>{
  const events=[];
  const pdf={numPages:20000,async getPage(number){
    events.push('read '+number);
    assert.equal(number,2);
    return {async getTextContent(){return {items:[{str:'pair',hasEOL:true},{str:'words'}]};},
      cleanup(){events.push('clean '+number);}};
  }};
  const controller=new AbortController();
  await scanDocument(pdf,searchPattern('pair words'),{
    signal:controller.signal,
    getLayer:n=>n===1?{textContentItemsStr:['Pair words PAIR words']}:null,
    isActive:n=>n===1,
    onMatches(n,page){
      events.push('hit '+n+' '+page.hits.length);
      if(n===2)controller.abort();
    }
  });
  assert.deepEqual(events,['hit 1 2','read 2','hit 2 1','clean 2']);
});

for(const stage of ['page','text'])test('superseded '+stage+' request neither publishes stale hits nor leaks its page',async()=>{
  const events=[],controller=new AbortController();
  const pdf={numPages:2,async getPage(){
    events.push('read');
    if(stage==='page')controller.abort();
    return {async getTextContent(){
      events.push('extract');controller.abort();return {items:[{str:'old'}]};
    },cleanup(){events.push('clean');}};
  }};
  await scanDocument(pdf,searchPattern('old'),{
    signal:controller.signal,getLayer:()=>null,isActive:()=>false,onMatches(){assert.fail('stale hit');}
  });
  assert.deepEqual(events,stage==='page'?['read','clean']:['read','extract','clean']);
});

test('pages acquired by a pending render stay alive when text extraction fails',async()=>{
  const pdf={numPages:1,async getPage(){
    return {async getTextContent(){throw Error('extraction failed');},cleanup(){assert.fail('render in progress');}};
  }};
  await assert.rejects(scanDocument(pdf,searchPattern('new'),{
    signal:new AbortController().signal,getLayer:()=>null,isActive:()=>true,onMatches(){assert.fail('invalid hit');}
  }),/extraction failed/);
});

test('the UI replaces an in-flight search, navigates occurrences, and restores only live ranges on remount',async t=>{
  const {window}=new JSDOM(readFileSync(new URL('../src/reader/reader.html',import.meta.url),'utf8'));
  const {document}=window,$=id=>document.getElementById(id);
  const controller=new window.AbortController(),active=new Map(),jumps=[];
  t.after(()=>{controller.abort();window.close();});
  const highlights=new Map();
  window.CSS={highlights};
  window.Highlight=class extends Set {};
  const scroller=$('scroller');
  Object.defineProperties(scroller,{clientHeight:{value:500},clientWidth:{value:700}});
  window.Range.prototype.getBoundingClientRect=()=>({top:800,bottom:820,left:980,right:1080,width:100,height:20});
  function mount(){
    const textContentItemsStr=['旧。连续','阅读，连续阅读'];
    const textDivs=textContentItemsStr.map(str=>{
      const span=document.createElement('span');span.textContent=str;return span;
    });
    scroller.replaceChildren(...textDivs);
    active.set(1,{done:true,layer:{textContentItemsStr,textDivs}});
  }
  mount();
  let finish;
  const pending=new Promise(resolve=>{finish=resolve;});
  const pdf={numPages:2,async getPage(){
    return {getTextContent:()=>pending,cleanup(){}};
  }};
  const ui=installReaderSearch({document,pdf,scroller,active,signal:controller.signal,jump:n=>jumps.push(n)});
  function submit(value){
    $('search-input').value=value;
    $('search-panel').requestSubmit();
  }
  submit('旧');
  assert.equal($('search-count').textContent,'1 / 1');
  assert.equal($('search-count').getAttribute('aria-busy'),'true');
  submit('连续阅读');
  assert.equal($('search-count').textContent,'1 / 2');
  assert.deepEqual(jumps,[1,1]);
  finish({items:[{str:'旧'}]});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal($('search-count').getAttribute('aria-busy'),'false');
  const all=highlights.get('orna-search'),current=highlights.get('orna-search-current');
  assert.deepEqual([...all].map(String),['连续阅读','连续阅读']);
  assert.equal([...current][0].startOffset,2);
  assert.ok(scroller.scrollLeft>0&&scroller.scrollTop>0);
  $('search-prev').click();
  assert.equal($('search-count').textContent,'2 / 2');
  assert.equal([...current][0].startOffset,3);
  const node=[...current][0].startContainer;
  ui.detach(1);
  assert.equal(all.size,0);
  assert.equal(current.size,0);
  mount();ui.attach(1);
  assert.notEqual([...current][0].startContainer,node);
  assert.equal([...current][0].startOffset,3);
  controller.abort();
  assert.equal(highlights.size,0);
});

test('a pending first match cannot take over after a newer navigation',async t=>{
  const {window}=new JSDOM(readFileSync(new URL('../src/reader/reader.html',import.meta.url),'utf8'));
  const {document}=window,$=id=>document.getElementById(id),jumps=[];
  const controller=new window.AbortController();
  t.after(()=>{controller.abort();window.close();});
  let finish,ended=0;
  const page=new Promise(resolve=>{finish=resolve;});
  const search=installReaderSearch({document,pdf:{numPages:1,getPage:()=>page},scroller:$('scroller'),
    active:new Map(),signal:controller.signal,jump:n=>jumps.push(n),onSearchEnd:()=>ended++});
  $('search-input').value='chapter';
  $('search-panel').requestSubmit();
  search.cancelNavigation();
  finish({getTextContent:async()=>({items:[{str:'Chapter one'}]}),cleanup(){}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(jumps,[]);
  assert.equal($('search-count').textContent,'1');
  $('search-next').click();
  assert.deepEqual(jumps,[1]);
  assert.equal(ended,0);
  $('search-clear').click();
  assert.equal(ended,1);
});

test('the desktop search bar keeps the input, status and navigation together and labels every action',()=>{
  const {window}=new JSDOM(readFileSync(new URL('../src/reader/reader.html',import.meta.url),'utf8'));
  const {document}=window,panel=document.getElementById('search-panel');
  assert.equal(panel.getAttribute('aria-label'),'文档搜索');
  assert.equal(document.getElementById('search-toggle').getAttribute('aria-controls'),panel.id);
  assert.equal(panel.querySelector('.panel-heading'),null);
  for(const id of ['clear','close','prev','next']){
    const button=panel.querySelector('#search-'+id);
    assert.ok(button.getAttribute('aria-label')&&button.querySelector('svg[aria-hidden="true"]'));
  }
  window.close();
});

test('composition does not jump to partial input and a match beneath the search bar is brought into view',async t=>{
  const {window}=new JSDOM(readFileSync(new URL('../src/reader/reader.html',import.meta.url),'utf8'));
  const {document}=window,$=id=>document.getElementById(id),input=$('search-input'),panel=$('search-panel');
  const controller=new window.AbortController(),scroller=$('scroller'),jumps=[];
  t.after(()=>{controller.abort();window.close();});
  panel.hidden=false;
  panel.getBoundingClientRect=()=>({left:300,right:690,top:58,bottom:110});
  $('toolbar').getBoundingClientRect=()=>({bottom:48});
  window.Range.prototype.getBoundingClientRect=()=>({left:390,right:440,top:80,bottom:98,width:50,height:18});
  Object.defineProperties(scroller,{clientHeight:{value:500},clientWidth:{value:700}});
  const span=document.createElement('span');span.textContent='紫色书签';
  const layer={textContentItemsStr:[span.textContent],textDivs:[span]};
  const active=new Map([[1,{done:true,layer}]]);
  installReaderSearch({document,pdf:{numPages:1},scroller,active,signal:controller.signal,jump:n=>jumps.push(n)});
  input.value='紫';
  input.dispatchEvent(new window.InputEvent('input',{isComposing:true}));
  await new Promise(resolve=>setTimeout(resolve,270));
  assert.deepEqual(jumps,[]);
  input.value='紫色';input.dispatchEvent(new window.InputEvent('input'));
  scroller.scrollTop=250;
  panel.requestSubmit();
  assert.deepEqual(jumps,[1]);
  assert.ok(scroller.scrollTop<=212);
  input.value='无命中';panel.requestSubmit();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal($('search-prev').disabled,true);
  assert.equal($('search-count').textContent,'未找到匹配项');
  $('search-clear').click();
  assert.equal(document.activeElement,input);
  assert.equal($('search-count').textContent,'');
});
