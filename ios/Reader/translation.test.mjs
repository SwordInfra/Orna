import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {build} from 'esbuild';
import {JSDOM} from 'jsdom';
import {installMobileTranslation,readerTranslation} from './translation.mjs';
import {getLocale,resolveLanguage,setLocale} from '../../src/i18n.mjs';
import {installSelectionUI} from '../../src/reader/selection-ui.mjs';

// JSDOM cannot generate a trusted user click. Inject only the capture
// listener's event while retaining the real selection and panel lifecycle.
function setup({document,...options}){
  let capture;
  const bridge=readerTranslation({...options,document:{
    defaultView:document?.defaultView,
    getElementById:id=>document?.getElementById(id),
    addEventListener(type,handler){assert.equal(type,'click');capture=handler;},
  }});
  const tap=(id='selection-translate',isTrusted=true,eventPhase=2)=>
    capture({isTrusted,eventPhase,target:{closest:()=>({id})}});
  return {bridge,tap};
}

test('a user gesture must be trusted, current, single-use and match the requested action',async()=>{
  let calls=0;
  const {bridge,tap}=setup({signal:new AbortController().signal,send:async()=>{calls++;return {ok:true,text:'ok'};}});
  const translate=()=>bridge.translate('source','ja');
  await translate();
  tap('selection-translate',false);await translate();
  tap('selection-translate',true,0);await translate();
  tap('selection-copy');await translate();
  tap('translation-settings');await translate();
  tap('translation-run');await bridge.openTranslationSettings();
  assert.equal(calls,0);
  tap('translation-run');await translate();await translate();
  assert.equal(calls,1);
});

test('the Safari translation adapter leaves transport and credentials outside the reader',async()=>{
  const {outputFiles}=await build({entryPoints:['ios/Reader/translation.mjs'],bundle:true,
    platform:'browser',target:'safari17',format:'esm',write:false});
  assert.doesNotMatch(outputFiles[0].text,/api\.deepseek\.com|translation\/config|api_key|fetch\(|chrome\.(storage|runtime)/);
});

test('the reader sends only an explicit PDF translation and opens settings without a payload',async t=>{
  // Exercise the existing selection controller with a real DOM range.
  const dom=new JSDOM(readFileSync(new URL('../../src/reader/reader.html',import.meta.url),'utf8'),{pretendToBeVisual:true});
  const {window}=dom,{document}=window,$=id=>document.getElementById(id);
  const abort=new window.AbortController(),calls=[],language=getLocale();
  t.after(()=>{setLocale(language);abort.abort();window.close();});
  setLocale(resolveLanguage('auto','zh-Hant-HK'));
  const {bridge:options,tap}=setup({document,signal:abort.signal,send:async(...args)=>{
    calls.push(args);
    return calls.length===1?{ok:false,error:'translation_not_configured'}:{ok:true,text:'  訳文  '};
  }});
  const scroller=$('scroller');
  $('pages').innerHTML='<div class="pdf-page" data-page="2"><div class="textLayer"><span>Before. Selected text. After.</span></div></div>';
  window.Range.prototype.getBoundingClientRect=()=>({left:20,top:80,right:140,bottom:100,width:120,height:20});
  installSelectionUI({document,scroller,signal:abort.signal,...options});
  async function select(node){
    const range=document.createRange();
    range.setStart(node,8);range.setEnd(node,22);
    const selection=window.getSelection();
    selection.removeAllRanges();selection.addRange(range);
    document.dispatchEvent(new window.Event('selectionchange'));
    await new Promise(resolve=>window.requestAnimationFrame(resolve));
  }
  const other=document.createTextNode('Outside the document text layer');
  scroller.appendChild(other);
  await select(other);
  assert.equal($('selection-toolbar').hidden,true);
  const source=$('pages').querySelector('span').firstChild;
  await select(source);
  assert.equal($('selection-toolbar').hidden,false);
  assert.deepEqual(calls,[]);
  tap();
  await $('selection-translate').onclick();
  assert.deepEqual(calls,[['translate',{text:'Selected text.',target:'zh-TW',requestId:1}]]);
  assert.equal($('translation-settings').hidden,false);
  tap('translation-settings');
  await $('translation-settings').onclick();
  assert.deepEqual(calls[1],['translationSettings']);
  const target=$('translation-target');
  target.value='ja';target.dispatchEvent(new window.Event('change'));
  assert.equal(calls.length,2);
  tap('translation-run');
  await $('translation-run').onclick();
  assert.deepEqual(calls[2],['translate',{text:'Selected text.',target:'ja',requestId:2}]);
  assert.equal($('translation-result').textContent,'訳文');
  $('translation-close').click();
  await select(source);
  tap();
  await $('selection-translate').onclick();
  assert.equal(calls[3][1].target,'zh-TW');
});

test('translation validates before crossing the bridge and only exposes known failures',async()=>{
  let calls=0,reply;
  const {bridge,tap}=setup({signal:new AbortController().signal,targetLanguage:'en',
    send:async()=>{calls++;return reply;}});
  const translate=(...args)=>{tap();return bridge.translate(...args);};
  for(const [text,target] of [['   ','en'],['x'.repeat(6001),'ja'],['hello',['en']],['x','auto'],['x','constructor']]){
    assert.deepEqual(await translate(text,target),{ok:false,error:'translation_invalid_text'});
  }
  assert.equal(calls,0);
  reply={ok:true,text:' translated ',extra:'ignored'};
  assert.deepEqual(await translate('x'.repeat(6000)),{ok:true,text:'translated'});
  for(reply of [null,{ok:true,text:' '},{ok:true,text:'x'.repeat(32001)},{ok:false,error:'provider detail'},
    {ok:'true',text:'malformed'}]){
    assert.deepEqual(await translate('hello'),{ok:false,error:'translation_unavailable'});
  }
  reply={ok:false,error:'translation_invalid_key',extra:'ignored'};
  assert.deepEqual(await translate('hello'),{ok:false,error:'translation_invalid_key'});
});

test('late translations cannot replace a newer result or survive closure',async()=>{
  const abort=new AbortController(),finish=[];
  let cancels=0;
  const {bridge:options,tap}=setup({signal:abort.signal,send:async type=>{
    if(type==='cancelTranslation'){cancels++;return;}
    return new Promise(resolve=>finish.push(resolve));
  }});
  tap();const older=options.translate('one');
  tap();const newer=options.translate('two');
  assert.equal(cancels,1);
  finish[1]({ok:true,text:'new'});finish[0]({ok:true,text:'old'});
  assert.deepEqual(await newer,{ok:true,text:'new'});
  const unavailable={ok:false,error:'translation_unavailable'};
  assert.deepEqual(await older,unavailable);
  tap();const pending=options.translate('three');
  abort.abort();
  assert.equal(cancels,2);
  finish[2]({ok:true,text:'stale'});
  assert.deepEqual(await pending,unavailable);
  assert.deepEqual(await options.translate('four'),unavailable);
  await options.openTranslationSettings();
  assert.equal(finish.length,3);
});

test('changing target permits immediate retry while cancellation is still being delivered',async t=>{
  const {window}=new JSDOM('<select id="translation-target"></select>');
  const abort=new window.AbortController(),calls=[],finish=[];
  t.after(()=>{abort.abort();window.close();});
  const {bridge,tap}=setup({document:window.document,signal:abort.signal,send:(type,payload)=>{
    calls.push({type,...payload});
    return new Promise(resolve=>finish.push(resolve));
  }});
  tap();const first=bridge.translate('source','en');
  window.document.querySelector('select').dispatchEvent(new window.Event('change'));
  assert.deepEqual(calls[1],{type:'cancelTranslation',requestId:calls[0].requestId});
  tap('translation-run');const second=bridge.translate('source','ja');
  assert.equal(calls[2].target,'ja');
  assert.ok(calls[2].requestId>calls[0].requestId);
  finish[1]({ok:true});finish[2]({ok:true,text:'new'});finish[0]({ok:true,text:'stale'});
  assert.deepEqual(await second,{ok:true,text:'new'});
  assert.equal((await first).ok,false);
});

test('dismissing the panel revokes the pending bridge operation',async t=>{
  const {window}=new JSDOM('<div id="translation-panel"></div>');
  const abort=new window.AbortController(),calls=[];
  t.after(()=>{abort.abort();window.close();});
  let resolve;
  const {bridge,tap}=setup({document:window.document,signal:abort.signal,send:async type=>{
    calls.push(type);
    if(type==='translate')return new Promise(r=>{resolve=r;});
  }});
  tap();
  const request=bridge.translate('sample','en');
  window.document.getElementById('translation-panel').hidden=true;
  await Promise.resolve();
  assert.deepEqual(calls,['translate','cancelTranslation']);
  resolve({ok:true,text:'stale'});
  assert.equal((await request).ok,false);
});

function mobilePanel(t,send=async()=>({ok:true,text:'译文'}),custom=true){
  const dom=new JSDOM(readFileSync(new URL('../../src/reader/reader.html',import.meta.url),'utf8'),{pretendToBeVisual:true});
  const {window}=dom,{document}=window,$=id=>document.getElementById(id);
  const abort=new window.AbortController(),signal=abort.signal,locale=getLocale();
  setLocale('zh-CN');
  t.after(()=>{abort.abort();window.close();setLocale(locale);});
  if(custom){window.CSS={highlights:new Map()};window.Highlight=class extends Set{};}
  const marks=()=>Array.from(window.CSS?.highlights.get('orna-translation')??[]);
  const panel=$('translation-panel'),bar=$('selection-toolbar'),scroller=$('scroller');
  panel.insertAdjacentHTML('afterbegin','<span id="translation-page"></span><button id="translation-locate"></button>'+
    '<span id="translation-from"></span><div id="translation-source"></div>');
  $('pages').innerHTML=[2,3].map(page=>'<div class="pdf-page" data-page="'+page+'"><div class="textLayer"><span></span></div></div>').join('');
  const pages=Array.from($('pages').children);
  pages[0].getBoundingClientRect=()=>({top:100,height:700});
  scroller.getBoundingClientRect=()=>({top:80,height:400});
  window.Range.prototype.getBoundingClientRect=()=>({left:10,right:170,width:160,top:310,bottom:330,height:20});
  Object.defineProperties(bar,{offsetWidth:{value:180},offsetHeight:{value:48}});
  const jumps=[],calls=[];
  const {tap,bridge}=setup({document,signal,send:(...args)=>{calls.push(args);return send(...args);}});
  const controller=installSelectionUI({document,scroller,signal,...bridge});
  installMobileTranslation({document,signal,locale:'zh-CN',view:{jump:(...args)=>jumps.push(args)}});
  const frame=()=>new Promise(resolve=>window.requestAnimationFrame(resolve));
  async function select(start,end='',offset=0){
    const first=pages[0].querySelector('span'),last=pages[1].querySelector('span');
    first.textContent=start;last.textContent=end;
    first.dispatchEvent(new window.Event('pointerdown',{bubbles:true}));
    const range=document.createRange();
    range.setStart(first.firstChild,offset);
    range.setEnd(end?last.firstChild:first.firstChild,end?end.length:start.length);
    const selected=window.getSelection();
    selected.removeAllRanges();selected.addRange(range);
    document.dispatchEvent(new window.Event('selectionchange'));
    first.dispatchEvent(new window.Event('pointercancel',{bubbles:true}));
    await frame();
    assert.equal(bar.hidden,false);
  }
  function translate(id='selection-translate'){tap(id);return $(id).onclick();}
  return {window,document,$,select,translate,frame,panel,bar,jumps,pages,calls,controller,abort,marks};
}

test('mobile translation survives sidebar reflow and returns to the original passage across pages',async t=>{
  let finish;
  const ui=mobilePanel(t,async()=>new Promise(resolve=>{finish=resolve;}));
  const {$,select,translate,frame,panel,bar,window,controller,pages,jumps,calls}=ui;
  await select('Visit the ','sea.');
  assert.equal(bar.style.left,'8px');
  assert.equal(bar.style.top,'250px');
  assert.equal(bar.dataset.side,'above');
  assert.deepEqual(calls,[]);
  const pending=translate();
  assert.equal(panel.dataset.state,'loading');
  assert.deepEqual(ui.marks().map(String),['Visit the ','sea.']);
  assert.equal(panel.style.top,'');
  assert.equal($('translation-page').textContent,'原文 · 第 2–3 页');
  assert.equal($('translation-source').textContent,'Visit the sea.');
  assert.equal($('translation-from').textContent,'英语 →');
  assert.equal(window.getSelection().rangeCount,0);
  window.dispatchEvent(new window.Event('resize'));
  $('scroller').dispatchEvent(new window.Event('scroll'));
  controller.hide(); // view.invalidate() discards the old PDF.js text layers.
  for(const page of pages)page.replaceChildren();
  finish({ok:true,text:'看海。'});
  await pending;
  assert.equal(panel.hidden,false);
  assert.equal(panel.dataset.state,'ready');
  assert.equal($('translation-result').textContent,'看海。');
  assert.equal($('translation-run').hidden,true);
  $('translation-locate').click();
  await frame();
  assert.equal(panel.hidden,true);
  assert.equal($('translation-source').textContent,'');
  assert.deepEqual(jumps,[[2,'initial']]);
  assert.equal($('scroller').scrollTop,110);
  assert.equal(calls.length,1);
});

test('language hints stay local, manual target changes wait for a new action, and errors can be retried',async t=>{
  let denied=true;
  const {$,select,translate,panel,calls,window}=mobilePanel(t,async()=>denied?
    {ok:false,error:'translation_not_configured'}:{ok:true,text:'Recovered'});
  for(const [sample,label] of [['你好','中文 →'],['これは日本語です','日语 →'],['안녕하세요','韩语 →'],['123 × 4','']]){
    await select(sample);
    await translate();
    assert.equal($('translation-from').textContent,label);
    assert.equal($('translation-from').hidden,!label);
    assert.equal($('translation-page').textContent,'原文 · 第 2 页');
    assert.equal(panel.dataset.state,'error');
    assert.equal($('translation-settings').hidden,false);
    if(label)$('translation-close').click();
  }
  const target=$('translation-target');
  target.value='ja';target.dispatchEvent(new window.Event('change'));
  assert.equal(calls.length,4);
  assert.equal(panel.dataset.state,'idle');
  assert.equal($('translation-run').hidden,false);
  denied=false;
  await translate('translation-run');
  assert.equal(calls[4][1].target,'ja');
  assert.equal($('translation-result').textContent,'Recovered');
  panel.dispatchEvent(new window.Event('cancel'));
  assert.equal(panel.hidden,true);
  assert.equal($('translation-result').textContent,'');
});

test('native selection without a terminal pointer event still shows and updates the toolbar',async t=>{
  const {window,document,bar,pages,frame,translate,$}=mobilePanel(t);
  const first=pages[0].querySelector('span');
  first.textContent='Willow Meadow';
  const down=new window.Event('pointerdown',{bubbles:true});
  Object.defineProperty(down,'pointerType',{value:'touch'});
  first.dispatchEvent(down);
  const selected=window.getSelection();
  selected.setBaseAndExtent(first.firstChild,0,first.firstChild,6);
  document.dispatchEvent(new window.Event('selectionchange'));
  await frame();
  assert.equal(bar.hidden,false);
  selected.extend(first.firstChild,13);
  document.dispatchEvent(new window.Event('selectionchange'));
  await frame();
  await translate();
  assert.equal($('translation-source').textContent,'Willow Meadow');
});

test('the toolbar avoids an iPad sidebar and both selection handles',async t=>{
  const {$,window,select,bar,translate,panel}=mobilePanel(t);
  window.webkit={messageHandlers:{reader:{}}};
  $('scroller').getBoundingClientRect=()=>({left:302,right:910,top:60,bottom:670});
  window.Range.prototype.getBoundingClientRect=()=>({left:310,right:336,width:26,top:606,bottom:627,height:21});
  await select('First');
  assert.equal(bar.dataset.side,'above');
  assert.equal(bar.style.top,'538px');
  assert.equal(bar.style.left,'310px');
  await translate();
  $('translation-close').click();
  assert.equal(panel.hidden,true);
  assert.equal($('translation-source').textContent,'');
  window.Range.prototype.getBoundingClientRect=()=>({left:310,right:336,width:26,top:91,bottom:112,height:21});
  await select('Second');
  assert.equal(bar.dataset.side,'below');
  assert.equal(bar.style.top,'132px');
  assert.equal(bar.style.left,'310px');
  await translate();
  assert.equal($('translation-source').textContent,'Second');
});

test('app-origin copy fallback is local and releases the native selection after copying',async t=>{
  const {$,document,window,select,translate,bar,calls}=mobilePanel(t);
  const copies=[];
  document.execCommand=command=>{
    assert.equal(command,'copy');
    copies.push(document.activeElement?.value||window.getSelection().toString());
    return true;
  };
  await select('One sentence.');
  await $('selection-copy').onclick();
  assert.deepEqual(copies,['One sentence.']);
  assert.deepEqual(calls,[]);
  await new Promise(resolve=>setTimeout(resolve,730));
  assert.equal(bar.hidden,true);
  assert.equal(window.getSelection().rangeCount,0);
  await select('Next sentence.');
  await translate();
  await $('translation-copy').onclick();
  assert.deepEqual(copies,['One sentence.','译文']);
  assert.equal(document.querySelector('body > textarea'),null);
});

test('a temporary mark follows the same occurrence across PDF.js node splits, rerenders and closure',async t=>{
  const {$,window,select,translate,marks,frame,pages,calls,abort}=mobilePanel(t);
  const other={};
  window.CSS.highlights.set('orna-search',other);
  await select('echo echo','',5);await translate();
  assert.equal(marks()[0].startOffset,5);
  assert.equal(marks()[0].toString(),'echo');
  assert.equal(calls[0][1].text,'echo');
  pages[0].innerHTML='<div class="textLayer"><span>echo e</span><span>cho!</span></div>';
  await Promise.resolve();await frame();
  assert.equal(marks()[0].startOffset,5);
  assert.equal(marks()[0].endOffset,3);
  assert.equal(marks()[0].toString(),'echo');
  pages[0].querySelector('.textLayer').textContent='echo wrong';
  await Promise.resolve();await frame();
  assert.deepEqual(marks(),[]);
  pages[0].querySelector('.textLayer').textContent='echo echo';
  await Promise.resolve();await frame();
  assert.equal(marks()[0].toString(),'echo');
  $('translation-close').click();
  assert.deepEqual(marks(),[]);
  assert.equal(window.CSS.highlights.get('orna-search'),other);
  assert.equal(calls.length,1);
  pages[0].innerHTML='<div class="textLayer"><span></span></div>';
  await select('next');await translate();abort.abort();
  assert.equal(window.CSS.highlights.has('orna-translation'),false);
});

test('locate waits for the rebuilt line and stops adjusting as soon as the user takes over',async t=>{
  const {$,window,select,translate,marks,frame,pages,calls,bar}=mobilePanel(t);
  await select('the river');await translate();
  pages[0].replaceChildren();
  const scroller=$('scroller');
  scroller.getBoundingClientRect=()=>({top:80,height:400,left:0,right:320,width:320});
  $('translation-locate').click();await frame();
  assert.equal(scroller.scrollTop,110);
  assert.deepEqual(marks(),[]);
  window.Range.prototype.getBoundingClientRect=()=>({top:240,left:410,right:510,width:100,height:20});
  pages[0].innerHTML='<div class="textLayer"><span>the </span><span>river</span></div>';
  await Promise.resolve();await frame();
  assert.equal(scroller.scrollTop,150);
  assert.equal(scroller.scrollLeft,300);
  assert.equal(marks()[0].toString(),'the river');
  assert.equal(bar.hidden,true);
  assert.equal(window.getSelection().rangeCount,0);
  scroller.dispatchEvent(new window.Event('wheel',{bubbles:true}));
  assert.deepEqual(marks(),[]);
  pages[0].replaceChildren(pages[0].firstChild.cloneNode(true));
  await Promise.resolve();await frame();
  assert.equal(scroller.scrollTop,150);
  assert.equal(scroller.scrollLeft,300);
  assert.deepEqual(marks(),[]);
  assert.equal(calls.length,1);
});

test('the WebKit fallback clips text rectangles to the PDF page and removes them on dismissal',async t=>{
  const {$,window,select,translate,pages}=mobilePanel(t,undefined,false);
  pages[0].getBoundingClientRect=()=>({left:20,top:100,right:120,bottom:300,width:100,height:200});
  window.Range.prototype.getClientRects=()=>[
    {left:-40,top:90,right:60,bottom:140,width:100,height:50},
    {left:160,top:130,right:200,bottom:150,width:40,height:20},
  ];
  await select('Original');await translate();
  const boxes=pages[0].querySelectorAll('.translation-mark');
  assert.equal(boxes.length,1);
  assert.equal(boxes[0].style.left,'0%');assert.equal(boxes[0].style.top,'0%');
  assert.equal(boxes[0].style.width,'40%');assert.equal(boxes[0].style.height,'20%');
  $('translation-close').click();assert.equal(boxes[0].isConnected,false);
});
