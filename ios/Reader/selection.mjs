// WebKit owns text selection and both drag handles. Only the document's
// selection uses Orna's actions. Never suppress editing in a text field.
export function installSelectionGestures({document,signal,textSelector,notify,getOrigin,openBookmark}){
  const win=document.defaultView,scroller=document.getElementById('scroller');
  const bar=document.getElementById('selection-toolbar'),button=document.getElementById('selection-bookmark');
  const layer=node=>(node?.nodeType===1?node:node?.parentElement)?.closest(textSelector);
  const editable='input,textarea,select,[contenteditable=true]';
  let scoped=false,press;
  function setScope(body){
    if(scoped===body)return;
    scoped=body;
    notify?.('selectionScope',{body});
  }
  function updateScope(){
    const selected=win.getSelection();
    setScope(Boolean(!signal.aborted&&!document.querySelector('dialog[open]')&&
      !document.activeElement?.closest(editable)&&selected?.rangeCount&&!selected.isCollapsed&&
      layer(selected.anchorNode)&&layer(selected.focusNode)));
  }
  // Keep the range on the page. A changed selection, even the same phrase
  // at a different position, does not belong to this tap.
  function matches({range,text}){
    const selected=win.getSelection();
    if(!selected?.rangeCount||selected.isCollapsed)return false;
    const current=selected.getRangeAt(0);
    return current.startContainer===range.startContainer&&current.startOffset===range.startOffset&&
      current.endContainer===range.endContainer&&current.endOffset===range.endOffset&&selected.toString()===text;
  }
  function snapshot(){
    const source=getOrigin();
    if(!openBookmark||bar.hidden||!source?.range||!matches(source))return;
    return {range:source.range,text:source.text};
  }
  function open(source){
    if(!source||signal.aborted||document.querySelector('dialog[open]')||
      !source.range.startContainer.isConnected||!layer(source.range.startContainer)||
      !layer(source.range.endContainer)||source.range.collapsed)return;
    setScope(false);
    bar.hidden=true;
    win.getSelection()?.removeAllRanges();
    openBookmark(source.text);
  }
  const cancel=()=>{press=null;};
  const inside=(event,rect)=>event.clientX>=rect.left&&event.clientX<=rect.right&&
    event.clientY>=rect.top&&event.clientY<=rect.bottom;
  const capture={signal,capture:true};
  document.addEventListener('pointerdown',event=>{
    cancel();
    if(!event.isTrusted)return;
    if(button?.contains(event.target)&&event.isPrimary&&event.button===0){
      const source=snapshot();
      if(source)press={source,id:event.pointerId,rect:button.getBoundingClientRect()};
    }else if(layer(event.target))setScope(true);
    else if(!bar.contains(event.target))setScope(false);
  },capture);
  document.addEventListener('pointermove',event=>{
    if(press&&event.pointerId===press.id&&!inside(event,press.rect))cancel();
  },capture);
  // A native tap can collapse the selection, hide the bar and swallow click.
  // Consume only a matching physical release inside the original button.
  document.addEventListener('pointerup',event=>{
    if(!event.isTrusted)return;
    const tap=press;
    cancel();
    if(tap&&tap.id===event.pointerId&&inside(event,tap.rect)&&
        (win.getSelection()?.isCollapsed||matches(tap.source)))open(tap.source);
    updateScope();
  },capture);
  document.addEventListener('pointercancel',()=>{cancel();updateScope();},capture);
  button?.addEventListener('click',event=>{
    // VoiceOver and keyboard activation may have no pointer sequence.
    if(event.isTrusted&&event.detail===0)open(snapshot());
  },{signal});
  document.addEventListener('selectionchange',()=>{
    if(press&&!win.getSelection()?.isCollapsed&&!matches(press.source))cancel();
    updateScope();
  },{signal});
  document.addEventListener('focusin',event=>{
    if(event.target.closest(editable+',dialog')){cancel();setScope(false);}
    else updateScope();
  },capture);
  document.addEventListener('focusout',updateScope,capture);
  document.addEventListener('keydown',cancel,capture);
  scroller.addEventListener('scroll',cancel,{signal,passive:true});
  win.addEventListener('resize',cancel,{signal});
  win.addEventListener('blur',()=>{cancel();setScope(false);},{signal});
  signal.addEventListener('abort',()=>{cancel();setScope(false);},{once:true});
  return matches;
}
