import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {build} from 'esbuild';
import {JSDOM} from 'jsdom';
import {readerTranslation} from '../ios/Reader/translation.mjs';
import {getLocale,resolveLanguage,setLocale} from '../src/i18n.mjs';
import {installSelectionUI} from '../src/reader/selection-ui.mjs';

test('the Safari translation adapter leaves transport and credentials outside the reader',async()=>{
  const {outputFiles}=await build({entryPoints:['ios/Reader/translation.mjs'],bundle:true,
    platform:'browser',target:'safari17',format:'esm',write:false});
  assert.doesNotMatch(outputFiles[0].text,/api\.deepseek\.com|translation\/config|api_key|fetch\(|chrome\.(storage|runtime)/);
});

test('the reader sends only an explicit PDF translation and opens settings without a payload',async t=>{
  // Exercise the existing selection controller with a real DOM range.
  const dom=new JSDOM(readFileSync(new URL('../src/reader/reader.html',import.meta.url),'utf8'),{pretendToBeVisual:true});
  const {window}=dom,{document}=window,$=id=>document.getElementById(id);
  const abort=new window.AbortController(),calls=[],language=getLocale();
  t.after(()=>{setLocale(language);abort.abort();window.close();});
  setLocale(resolveLanguage('auto','zh-Hant-HK'));
  const options=readerTranslation({signal:abort.signal,send:async(...args)=>{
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
  await $('selection-translate').onclick();
  assert.deepEqual(calls,[['translate',{text:'Selected text.',target:'zh-TW'}]]);
  assert.equal($('translation-settings').hidden,false);
  await $('translation-settings').onclick();
  assert.deepEqual(calls[1],['translationSettings']);
  const target=$('translation-target');
  target.value='ja';target.dispatchEvent(new window.Event('change'));
  assert.equal(calls.length,2);
  await $('translation-run').onclick();
  assert.deepEqual(calls[2],['translate',{text:'Selected text.',target:'ja'}]);
  assert.equal($('translation-result').textContent,'訳文');
  $('translation-close').click();
  await select(source);
  await $('selection-translate').onclick();
  assert.equal(calls[3][1].target,'zh-TW');
});

test('translation validates before crossing the bridge and only exposes known failures',async()=>{
  let calls=0,reply;
  const {translate}=readerTranslation({signal:new AbortController().signal,targetLanguage:'en',
    send:async()=>{calls++;return reply;}});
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
  const options=readerTranslation({signal:abort.signal,send:()=>new Promise(resolve=>finish.push(resolve))});
  const older=options.translate('one'),newer=options.translate('two');
  finish[1]({ok:true,text:'new'});finish[0]({ok:true,text:'old'});
  assert.deepEqual(await newer,{ok:true,text:'new'});
  const unavailable={ok:false,error:'translation_unavailable'};
  assert.deepEqual(await older,unavailable);
  const pending=options.translate('three');
  abort.abort();
  finish[2]({ok:true,text:'stale'});
  assert.deepEqual(await pending,unavailable);
  assert.deepEqual(await options.translate('four'),unavailable);
  await options.openTranslationSettings();
  assert.equal(finish.length,3);
});
