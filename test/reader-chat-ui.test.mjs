import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
// Preload for deterministic unit-test turns. Browser tests cover lazy loading.
import '../src/reader/chat-markdown.mjs';
import {installChatUI} from '../src/reader/chat-ui.mjs';
import {installSelectionUI} from '../src/reader/selection-ui.mjs';

const tick=()=>new Promise(resolve=>setImmediate(resolve));
function setup(t,overrides={}){
 const dom=new JSDOM(readFileSync(new URL('../src/reader/reader.html',import.meta.url),'utf8'),{pretendToBeVisual:true});
 const win=dom.window,{document}=win,$=id=>document.getElementById(id);
 const controller=new win.AbortController(),signal=controller.signal,requests=[];
 t.after(()=>{controller.abort();win.close();});
 let page=3;
 const chat=installChatUI({document,signal,getPage:()=>page,getLanguage:()=>'zh-CN',
   pdf:{numPages:40,getPage:async n=>({getTextContent:async()=>({items:[{str:'hidden evidence '+n}]})})},
   url:'https://example.org/private.pdf',requestPermission:async()=>true,
   complete:async(messages,{onDelta})=>{
     requests.push(messages);
     const response=requests.length===1?'hidden summary':'<img src=x>Answer';
     onDelta(response);
     return response;
   },...overrides});
 installSelectionUI({document,scroller:$('scroller'),signal,quoteSelection:chat.quoteSelection,translate:async()=>({})});
 return {$,requests,controller,win,document,chat,setPage:n=>page=n};
}
test('opening initializes privately once, sending streams only the answer and refreshes page evidence',async t=>{
 const {$,requests,controller,setPage,win}=setup(t);
 assert.equal(requests.length,0);
 $('chat-toggle').click();await tick();
 assert.equal(requests.length,1);
 assert.match(requests[0][0].content,/private.pdf/);
 assert.match(requests[0][0].content,/hidden evidence 3/);
 assert.doesNotMatch($('chat-panel').textContent,/private.pdf|hidden evidence|hidden summary/);
 $('chat-input').value='Question?';
 $('chat-input').dispatchEvent(new win.Event('input'));
 setPage(12);$('chat-send').click();await tick();
 assert.equal(requests.length,2);
 assert.match(requests[1].at(-1).content,/hidden evidence 12/);
 assert.match(requests[1].at(-1).content,/Question/);
 assert.match($('chat-log').textContent,/Question\?.*<img src=x>Answer/s);
 assert.equal($('chat-log').querySelector('img'),null);
 assert.doesNotMatch($('chat-panel').textContent,/hidden|private.pdf/);
 $('chat-close').click();$('chat-toggle').click();await tick();
 assert.equal(requests.length,2);
 assert.match($('chat-log').textContent,/Question/);
 controller.abort();
 assert.equal($('chat-log').textContent,'');
 assert.equal($('chat-panel').hidden,true);
});
test('selection brings a removable page reference into the composer without submitting the quote or changing the draft',async t=>{
 const {$,win,document,requests,chat}=setup(t);
 $('pages').innerHTML='<div class="pdf-page" data-page="8"><div class="textLayer"><span>Selected sentence</span></div></div>';
 win.Range.prototype.getBoundingClientRect=()=>({left:50,right:140,top:120,bottom:145,width:90,height:25});
 const range=document.createRange();range.selectNodeContents($('pages').querySelector('span').firstChild);
 win.getSelection().addRange(range);document.dispatchEvent(new win.Event('selectionchange'));
 await new Promise(resolve=>win.requestAnimationFrame(resolve));
 assert.equal(requests.length,0);
 assert.equal($('selection-chat').hidden,false);
 $('selection-chat').click();await tick();
 assert.equal($('selection-toolbar').hidden,true);
 assert.equal($('chat-panel').hidden,false);
 assert.equal(requests.length,1);
 assert.doesNotMatch(JSON.stringify(requests),/Selected sentence/);
 assert.match($('chat-quote').textContent,/8/);
 assert.match($('chat-quote').textContent,/Selected sentence/);
 assert.equal(document.activeElement,$('chat-input'));
 $('chat-input').value='Explain';
 $('chat-unquote').click();
 assert.equal($('chat-quote').hidden,true);
 chat.quoteSelection({text:'Replacement',page:8,endPage:8});
 assert.equal($('chat-input').value,'Explain');
 const enter=opts=>$('chat-input').dispatchEvent(new win.KeyboardEvent('keydown',{key:'Enter',bubbles:true,...opts}));
 enter({isComposing:true});enter({shiftKey:true});
 assert.equal(requests.length,1);
 enter();await tick();
 assert.match(requests[1].at(-1).content,/Replacement/);
 assert.doesNotMatch(JSON.stringify(requests),/Selected sentence/);
 assert.equal($('chat-quote').hidden,true);
});
test('floating chat always stays over the PDF, can be moved and re-docked without a pin switch',async t=>{
 const {$,win,requests}=setup(t);
 $('chat-toggle').click();await tick();$('chat-pop').click();
 assert.equal($('chat-panel').dataset.floating,'true');
 const move=(x,y)=>{
   const fire=(target,type,x,y)=>target.dispatchEvent(new win.MouseEvent(type,{clientX:x,clientY:y,bubbles:true}));
   fire($('chat-heading'),'pointerdown',20,20);fire(win,'pointermove',x,y);fire(win,'pointerup',x,y);
 };
 move(200,180);
 const panel=$('chat-panel'),pos=panel.style.left;
 assert.equal($('chat-pin'),null);
 assert.equal(pos,'180px');
 $('chat-input').value='draft';
 $('scroller').dispatchEvent(new win.MouseEvent('pointerdown',{bubbles:true}));
 $('scroller').dispatchEvent(new win.Event('scroll'));
 assert.equal(panel.hidden,false);
 assert.equal(panel.style.left,pos);
 move(600,200);
 assert.equal(panel.style.left,'580px');
 assert.equal($('chat-input').value,'draft');
 move(-999,-999);
 assert.ok(parseFloat($('chat-panel').style.left)>=0);
 assert.ok(parseFloat($('chat-panel').style.top)>=0);
 $('chat-pop').click();
 assert.equal($('chat-panel').dataset.floating,'false');
 assert.equal(requests.length,1);
});
test('denied access is retryable, no credentials are surfaced and closing cancels pending work',async t=>{
 let allowed=false,pending,count=0,openSettings=0;
 const {$}=setup(t,{requestPermission:async()=>allowed,openSettings:()=>openSettings++,
   complete:async(messages,{signal,onDelta})=>{
     if(++count===1)throw Error('translation_not_configured');
     return new Promise(resolve=>{pending={signal,finish:()=>{onDelta('late');resolve('late');}};});
   }});
 $('chat-toggle').click();await tick();
 assert.equal(count,0);
 allowed=true;$('chat-retry').click();await tick();
 assert.equal($('chat-settings').hidden,false);$('chat-settings').click();assert.equal(openSettings,1);
 $('chat-retry').click();await tick();$('chat-close').click();
 assert.ok(pending.signal.aborted);pending.finish();await tick();
 assert.doesNotMatch($('chat-panel').textContent,/late/);
});
test('failed streams clear partial output and retain the draft with its citation for retry',async t=>{
 let count=0;
 const {$,chat,win}=setup(t,{complete:async(messages,{onDelta})=>{
   if(++count===1)return 'summary';
   if(count===2){onDelta('partial');throw Error('sensitive details');}
   return 'success';
 }});
 chat.quoteSelection({page:4,endPage:5,text:'citation'});await tick();
 $('chat-input').value='Explain';$('chat-input').dispatchEvent(new win.Event('input'));
 $('chat-send').click();await tick();
 assert.doesNotMatch($('chat-panel').textContent,/partial|sensitive details/);
 assert.equal($('chat-input').value,'Explain');assert.equal($('chat-quote').hidden,false);
 $('chat-retry').click();await tick();
 assert.match($('chat-log').textContent,/success/);
});

test('retry sends the failed turn intact without combining it with a new draft',async t=>{
 const requests=[];
 let fail;
 const {$,win,chat}=setup(t,{complete:async messages=>{
   requests.push(messages);
   if(requests.length===2)return new Promise((_,reject)=>{fail=reject;});
   return 'ok';
 }});
 chat.quoteSelection({text:'old citation',page:3,endPage:3});await tick();
 $('chat-input').value='Old question';$('chat-input').dispatchEvent(new win.Event('input'));
 $('chat-send').click();await tick();
 $('chat-input').value='New draft';$('chat-input').dispatchEvent(new win.Event('input'));
 fail(Error('translation_unavailable'));await tick();
 assert.equal($('chat-quote').hidden,true);
 $('chat-retry').click();await tick();
 assert.deepEqual(requests[2],requests[1]);
 assert.equal($('chat-input').value,'New draft');
});

test('resize handles keep independent docked, floating and composer dimensions in the current reader',async t=>{
 const {$,win,document,requests}=setup(t);
 const panel=$('chat-panel'),input=$('chat-input');
 const drag=(target,x,y)=>{
   assert.ok(target);
   const fire=(el,type,clientX,clientY)=>el.dispatchEvent(new win.MouseEvent(type,{clientX,clientY,bubbles:true,cancelable:true}));
   fire(target,'pointerdown',300,200);fire(win,'pointermove',300+x,200+y);fire(win,'pointerup',300+x,200+y);
 };
 const handle=edge=>panel.querySelector('[data-chat-resize="'+edge+'"]');
 $('chat-toggle').click();await tick();
 panel.getBoundingClientRect=()=>({left:400,top:60,width:360,height:500,right:760,bottom:560});
 drag(handle('sw'),-40,-90);
 assert.equal(panel.style.width,'400px');
 assert.equal(panel.style.height,'410px');
 $('chat-pop').click();
 assert.notEqual(panel.style.height,'410px');
 drag(handle('nw'),-60,-20);
 assert.equal(panel.style.width,'420px');
 assert.equal(panel.style.height,'520px');
 assert.equal(panel.style.left,'340px');
 assert.equal(panel.style.top,'40px');
 input.getBoundingClientRect=()=>({height:parseFloat(input.style.height)||52});
 drag($('chat-input-resize'),0,-84);
 input.value='a longer question';
 input.dispatchEvent(new win.Event('input'));
 assert.equal(input.style.height,'136px');
 $('chat-pop').click();
 assert.equal(panel.style.width,'400px');
 assert.equal(panel.style.height,'410px');
 assert.equal(input.style.height,'136px');
 $('chat-pop').click();
 assert.equal(panel.style.width,'420px');
 assert.equal(panel.style.height,'520px');
 assert.equal(document.querySelector('#chat-input').value,'a longer question');
 $('chat-input-resize').dispatchEvent(new win.KeyboardEvent('keydown',{key:'ArrowDown'}));
 assert.equal(input.style.height,'128px');
 $('chat-input-resize').dispatchEvent(new win.MouseEvent('dblclick'));
 assert.equal(input.style.height,'52px');
 handle('w').dispatchEvent(new win.MouseEvent('dblclick'));
 assert.equal(panel.style.width,'');
 assert.equal(panel.style.height,'');
 assert.equal(requests.length,1);
});

test('streamed Markdown remains formatted after completion, while quoted and typed text stay literal',async t=>{
 let resolve,delta,requests=0;
 const {$,chat,win}=setup(t,{complete:async(messages,{onDelta})=>{
   if(!requests++)return '**hidden**';
   delta=onDelta;
   return new Promise(finish=>{resolve=finish;});
 }});
 chat.quoteSelection({text:'**verbatim**',page:3,endPage:3});await tick();
 $('chat-input').value='**why**';
 $('chat-input').dispatchEvent(new win.Event('input'));
 $('chat-send').click();await tick();
 delta('**One');delta(' answer**');
 await new Promise(r=>win.setTimeout(r,150));
 const log=$('chat-log');
 assert.equal(log.querySelector('.chat-answer strong')?.textContent,'One answer');
 assert.equal(log.querySelector('.chat-question strong'),null);
 assert.match(log.querySelector('.chat-question').textContent,/\*\*verbatim\*\*\*\*why\*\*/);
 delta(' ...');
 resolve('**One answer**\n\n- item');
 await tick();
 assert.equal(log.querySelector('.chat-answer li')?.textContent,'item');
 assert.doesNotMatch(log.textContent,/hidden|evidence/);
});
