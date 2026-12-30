import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
import {resolveLanguage} from '../src/i18n.mjs';
import {installSelectionUI,registerSelectionPresentation} from '../src/reader/selection-ui.mjs';
const tick=()=>new Promise(r=>setTimeout(r,35));
test('selection never automatically translates; copy, translate and close discard stale results',async()=>{
 const dom=new JSDOM(readFileSync(new URL('../src/reader/reader.html',import.meta.url),'utf8'),{pretendToBeVisual:true});
 const {window}=dom,{document}=window,$=id=>document.getElementById(id),scroller=$('scroller');
 $('pages').innerHTML='<div class="textLayer"><span>Selected PDF sentence</span></div>';
 window.Range.prototype.getBoundingClientRect=()=>({left:30,right:180,top:100,bottom:120,width:150,height:20});
 const range=document.createRange();range.selectNodeContents(scroller.querySelector('span').firstChild);window.getSelection().addRange(range);
 let clipboard='',call,finish;
 Object.defineProperty(window.navigator,'clipboard',{value:{writeText:async value=>{clipboard=value;}}});
 const abort=new window.AbortController();
 installSelectionUI({document,scroller,signal:abort.signal,targetLanguage:'en',translate:(text,target)=>{call={text,target};return new Promise(r=>{finish=r;});}});
 document.dispatchEvent(new window.Event('selectionchange'));await tick();
 assert.equal($('selection-toolbar').hidden,false);assert.equal(call,undefined);
 $('selection-copy').click();await tick();assert.equal(clipboard,'Selected PDF sentence');
 $('selection-translate').click();await tick();
 assert.deepEqual(call,{text:'Selected PDF sentence',target:'en'});
 assert.equal($('translation-panel').hidden,false);
 finish({ok:true,text:'Translated result'});await tick();
 assert.equal($('translation-result').textContent,'Translated result');
 $('translation-copy').click();await tick();assert.equal(clipboard,'Translated result');
 $('translation-run').click();await tick();$('translation-close').click();
 finish({ok:true,text:'STALE'});await tick();
 assert.equal($('translation-panel').hidden,true);assert.equal($('translation-result').textContent,'');
 abort.abort();dom.window.close();
});

test('each translation starts in the current extension language and manual choices stay local to the selection',async t=>{
 const dom=new JSDOM(readFileSync(new URL('../src/reader/reader.html',import.meta.url),'utf8'),{pretendToBeVisual:true});
 const {window}=dom,{document}=window,$=id=>document.getElementById(id),scroller=$('scroller');
 const abort=new window.AbortController(),calls=[],target=$('translation-target'),run=$('translation-run');
 t.after(()=>{abort.abort();window.close();});
 $('pages').innerHTML='<div class="textLayer"><span>First sentence</span><span>Second sentence</span></div>';
 window.Range.prototype.getBoundingClientRect=()=>({left:30,right:180,top:100,bottom:120,width:150,height:20});
 const ui=installSelectionUI({document,scroller,signal:abort.signal,targetLanguage:resolveLanguage('ja','zh-CN'),
   translate:(text,language)=>new Promise(finish=>calls.push({text,language,finish}))});
 async function start(index){
  const range=document.createRange();
  range.selectNodeContents(scroller.querySelectorAll('.textLayer span')[index].firstChild);
  window.getSelection().removeAllRanges();window.getSelection().addRange(range);
  document.dispatchEvent(new window.Event('selectionchange'));await tick();
  $('selection-translate').click();
 }
 await start(0);
 assert.equal(target.value,'ja');assert.equal(calls[0].language,'ja');
 target.value='en';target.dispatchEvent(new window.Event('change'));
 assert.equal(run.disabled,false);
 assert.equal(calls.length,1,'changing target never sends text automatically');
 run.click();assert.equal(calls[1].language,'en');
 calls[1].finish({ok:true,text:'English result'});await tick();
 calls[0].finish({ok:true,text:'Late Japanese result'});await tick();
 assert.equal($('translation-result').textContent,'English result');
 $('translation-close').click();await start(1);
 assert.equal(target.value,'ja');assert.equal(calls[2].language,'ja');
 assert.equal(calls[2].text,'Second sentence');
 ui.setTargetLanguage(resolveLanguage('auto','zh-Hant-HK'));
 assert.equal(target.value,'zh-TW');assert.equal(calls.length,3);
 calls[2].finish({ok:true,text:'Late result after preference change'});await tick();
 assert.equal($('translation-result').textContent,'');assert.equal($('translation-copy').hidden,true);
 run.click();assert.equal(calls[3].language,'zh-TW');
 $('translation-close').click();
 ui.setTargetLanguage(resolveLanguage('zh-CN','ja-JP'));await start(0);
 assert.equal(target.value,'zh-CN');assert.equal(calls[4].language,'zh-CN');
 // The browser consumes the first Escape to close its open options list.
 const escape=()=>target.dispatchEvent(new window.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
 const matches=target.matches.bind(target);
 window.CSS={supports:query=>query==='selector(:open)'};
 target.matches=selector=>selector===':open'||matches(selector);
 assert.equal(escape(),true);
 assert.equal($('translation-panel').hidden,false);
 window.CSS=undefined;target.matches=matches;
 escape();assert.equal($('translation-panel').hidden,true);
});

test('a reflow selection belongs only to its active presentation and never starts a request',async()=>{
 const dom=new JSDOM(readFileSync(new URL('../src/reader/reader.html',import.meta.url),'utf8'),{pretendToBeVisual:true});
 const {window}=dom,{document}=window,$=id=>document.getElementById(id),scroller=$('scroller');
 $('pages').innerHTML='<div class="flow-text"><span>Same passage</span></div>';
 window.Range.prototype.getBoundingClientRect=()=>({left:30,right:180,top:100,bottom:120,width:150,height:20});
 const owner=new window.AbortController(),session=new window.AbortController();
 let placed=0,calls=0;
 const ui=installSelectionUI({document,scroller,signal:owner.signal,translate:()=>{calls++;}});
 async function select(){
  const range=document.createRange();range.selectNodeContents(scroller.querySelector('span').firstChild);
  window.getSelection().removeAllRanges();window.getSelection().addRange(range);
  document.dispatchEvent(new window.Event('selectionchange'));await tick();
  return !$('selection-toolbar').hidden;
 }
 assert.equal(await select(),false);
 registerSelectionPresentation(document,{textSelector:'.textLayer,.flow-text',capture:()=>true,place(){placed++;},state(){},dismiss(){}},session.signal);
 assert.equal(await select(),true);assert.ok(placed>0);
 ui.hide();session.abort();
 assert.equal(await select(),false);assert.equal(calls,0);
 owner.abort();window.close();
});
