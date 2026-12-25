import {t} from '../i18n.mjs';
import {chatMessages,readChatPages} from './chat-context.mjs';
import {installChatWindow} from './chat-window.mjs';
import {modelErrors} from './selection-ui.mjs';

export function installChatUI({document,signal,pdf,url,getPage,getLanguage,isActive,requestPermission,complete,openSettings,beforeOpen}){
  const $=id=>document.getElementById(id),win=document.defaultView;
  const toggle=$('chat-toggle'),panel=$('chat-panel'),log=$('chat-log'),empty=$('chat-empty');
  const input=$('chat-input'),send=$('chat-send'),stop=$('chat-stop'),quoteBox=$('chat-quote');
  const feedback=$('chat-feedback'),status=$('chat-status'),settings=$('chat-settings'),retry=$('chat-retry');
  const layout=installChatWindow(document,signal),history=[];
  let pending=null,failedTurn=null,quote=null,initialized=false,markdown;
  function focus(){input.focus({preventScroll:true});}
  function feedbackText(text='',canRetry=false,canConfigure=false){
    feedback.hidden=!text;status.textContent=text;
    retry.hidden=!canRetry;settings.hidden=!canConfigure;
  }
  function controls(){
    const sending=Boolean(pending&&initialized);
    send.hidden=sending;stop.hidden=!sending;
    send.disabled=Boolean(pending)||!initialized||!input.value.trim()||quote?.text.length>12000;
    layout.fitInput();
    empty.hidden=log.childElementCount>0;log.hidden=!empty.hidden;
  }
  function pageLabel(item){
    return t('第 {0} 页',item.endPage!==item.page?item.page+'–'+item.endPage:item.page);
  }
  function setQuote(item){
    quote=item;quoteBox.hidden=!quote;
    $('chat-quote-page').textContent=quote?pageLabel(quote):'';
    $('chat-quote-text').textContent=quote?.text??'';
    if(quote?.text.length>12000)$('chat-quote-page').textContent=t('引用过长，请缩短选区。');
    controls();
  }
  function bubble(type,text){
    const node=document.createElement('div');
    node.className='chat-'+type;
    node.textContent=text;log.append(node);
    return node;
  }
  function startReply(turn,signal){
    const question=bubble('question',turn.question);
    if(turn.quote){
      const citation=document.createElement('blockquote');
      citation.textContent=pageLabel(turn.quote)+' · '+turn.quote.text;
      question.prepend(citation);
    }
    const answer=bubble('answer','');
    log.hidden=false;log.scrollTop=log.scrollHeight;
    let buffer='',timer;
    const clear=()=>win.clearTimeout(timer);
    signal.addEventListener('abort',clear,{once:true});
    async function paint(text){
      const render=await markdown;
      if(signal.aborted)return;
      const follow=log.scrollHeight-log.scrollTop-log.clientHeight<60;
      try{render(answer,text);}catch{answer.textContent=text;}
      if(follow)log.scrollTop=log.scrollHeight;
    }
    return {question,answer,
      append(delta){
        buffer+=delta;
        // Batch token-sized deltas. A split delimiter can change an earlier block.
        if(!timer)timer=win.setTimeout(()=>{timer=null;void paint(buffer);},80);
      },
      finish(text){clear();return paint(text);}
    };
  }
  function cancel(){
    if(!pending)return;
    const {controller,reply,turn}=pending;
    pending=null;controller.abort();
    if(reply){
      reply.question.remove();reply.answer.remove();
      // A draft started during generation belongs to a separate turn.
      if(!input.value&&!quote){input.value=turn.question;setQuote(turn.quote);}
    }
    feedbackText();controls();
  }
  async function run(repeat){
    if(pending||signal.aborted||panel.hidden)return;
    const initial=!initialized;
    const turn=repeat??{page:getPage(),language:getLanguage(),question:initial?'':input.value.trim(),quote:initial?null:quote};
    const {question}=turn;
    if(!initial&&(!question||turn.quote?.text.length>12000))return;
    failedTurn=null;
    const controller=new win.AbortController(),requestSignal=controller.signal;
    const reply=initial?null:startReply(turn,requestSignal);
    pending={controller,reply,turn};
    if(!initial&&(!repeat||input.value.trim()===question&&quote===turn.quote)){input.value='';setQuote(null);}
    feedbackText(t(initial?'正在读取文档…':'正在思考…'));controls();
    try{
      // Keep the permission prompt in the initiating user gesture.
      if(!await requestPermission())throw Error('translation_permission');
      requestSignal.throwIfAborted();
      const pages=await readChatPages({pdf,current:turn.page,question,quote:turn.quote,isActive,signal:requestSignal});
      requestSignal.throwIfAborted();
      const messages=chatMessages({...turn,url,total:pdf.numPages,pages,history});
      const answer=await complete(messages,{signal:requestSignal,onDelta:delta=>{
        // The first request produces a private reading note. Never render its
        // text, the source URL or automatically extracted PDF content.
        if(!reply||requestSignal.aborted)return;
        feedbackText();
        reply.append(delta);
      }});
      requestSignal.throwIfAborted();
      if(reply)await reply.finish(answer);
      requestSignal.throwIfAborted();
      history.push({...turn,answer});
      if(history.length>10)history.shift();
      pending=null;initialized=true;
      feedbackText(pages.length?'':t('这些页面没有可提取的文字。'));
      controls();
    }catch(error){
      if(requestSignal.aborted)return;
      cancel();
      failedTurn=turn;
      const code=error?.message;
      const message=['translation_balance','translation_rate_limited','translation_invalid_key','translation_not_configured','translation_model_error','translation_permission'].includes(code)
        ?modelErrors[code]:'对话暂不可用，请重试。';
      feedbackText(t(message),true,['translation_invalid_key','translation_not_configured','translation_model_error'].includes(code));
    }
  }
  function open(){
    if(signal.aborted)return;
    // Keep the Markdown, math and syntax libraries off the PDF opening path.
    markdown??=import('./chat-markdown.mjs').then(m=>m.renderAnswer,()=>((node,text)=>{node.textContent=text;}));
    beforeOpen?.();
    panel.hidden=false;toggle.setAttribute('aria-expanded','true');layout.fit();
    controls();focus();
    if(!initialized&&!pending)void run();
  }
  function close(){
    cancel();layout.release();
    panel.hidden=true;toggle.setAttribute('aria-expanded','false');
    if(!signal.aborted)toggle.focus({preventScroll:true});
  }
  toggle.disabled=false;
  toggle.onclick=()=>panel.hidden?open():close();
  $('chat-close').onclick=close;
  $('chat-unquote').onclick=()=>{setQuote(null);focus();};
  $('chat-compose').onsubmit=event=>{event.preventDefault();void run();focus();};
  input.addEventListener('input',controls,{signal});
  input.addEventListener('keydown',event=>{
    if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing){
      event.preventDefault();
      if(initialized)void run();
    }
  },{signal});
  panel.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&!event.isComposing){event.preventDefault();event.stopPropagation();close();}
  },{signal});
  settings.onclick=()=>openSettings?.();
  retry.onclick=()=>{void run(failedTurn);focus();};
  stop.onclick=()=>{cancel();focus();};
  signal.addEventListener('abort',()=>{
    close();toggle.disabled=true;initialized=false;failedTurn=null;history.length=0;
    input.value='';log.replaceChildren();setQuote(null);feedbackText();
  },{once:true});
  return {quoteSelection(item){
    if(signal.aborted)return;
    setQuote(item);open();
  }};
}
