// WebKit owns text selection and both drag handles. Only the document's
// selection uses Orna's actions. Never suppress editing in a text field.
export function installSelectionGestures({document,signal,textSelector,notify,getOrigin,openBookmark}){
  const win=document.defaultView,scroller=document.getElementById('scroller');
  const bar=document.getElementById('selection-toolbar'),button=document.getElementById('selection-bookmark');
  const layer=node=>(node?.nodeType===1?node:node?.parentElement)?.closest(textSelector);
  const editable='input,textarea,select,[contenteditable=true]';
  let scoped=false,press,openingTouch;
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
  function snapshot(physical=false){
    const source=getOrigin();
    if(!openBookmark||bar.hidden||!source?.range)return;
    // WebKit can collapse the live selection as the finger lands. The
    // visible action still belongs to the last range drawn by the toolbar.
    if(!matches(source)&&!(physical&&win.getSelection()?.isCollapsed))return;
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
    return true;
  }
  const cancel=()=>{press=null;};
  const inside=(event,rect)=>event.clientX>=rect.left&&event.clientX<=rect.right&&
    event.clientY>=rect.top&&event.clientY<=rect.bottom;
  const capture={signal,capture:true};
  document.addEventListener('pointerdown',event=>{
    if(!event.isTrusted)return;
    openingTouch=null;
    cancel();
    if(button?.contains(event.target)&&event.isPrimary&&event.button===0){
      const source=snapshot(true);
      if(source)press={source,id:event.pointerId,rect:button.getBoundingClientRect()};
    }else if(layer(event.target))setScope(true);
    else if(!bar.contains(event.target))setScope(false);
  },capture);
  document.addEventListener('pointermove',event=>{
    if(press&&event.pointerId===press.id&&!inside(event,press.rect))cancel();
  },capture);
  // On a repeated selection WebKit may consume BOTH pointerup and touchend.
  // Activate the reversible, local editor on the trusted contact itself.
  // Nothing here authorizes saving or sharing. Leave the handles untouched.
  button?.addEventListener('touchstart',event=>{
    if(!event.isTrusted)return;
    if(event.touches.length!==1){cancel();return;}
    const finger=event.touches[0],rect=press?.rect??button.getBoundingClientRect();
    const source=press?.source??snapshot(true);
    cancel();
    if(!source||!inside(finger,rect)||(!win.getSelection()?.isCollapsed&&!matches(source)))return;
    event.preventDefault();
    if(open(source))openingTouch={id:finger.identifier,rect};
  },{...capture,passive:false});
  // A touch keeps its initial target even when the toolbar is hidden.
  // Cancel a slide off the button without affecting a later editor gesture.
  function finishOpening(event){
    if(!event.isTrusted||!openingTouch)return;
    const finger=Array.from(event.changedTouches).find(t=>t.identifier===openingTouch.id);
    if(!finger)return;
    const outside=!inside(finger,openingTouch.rect);
    if(!outside&&event.type==='touchmove')return;
    openingTouch=null;
    const editor=document.getElementById('bookmark-editor');
    if(outside&&editor?.open)editor.dispatchEvent(new win.Event('cancel',{cancelable:true}));
  }
  for(const type of ['touchmove','touchend','touchcancel'])
    button?.addEventListener(type,finishOpening,{signal,passive:true});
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
    if(!event.target.closest(editable+',dialog'))return updateScope();
    // WebKit may clear the page range on field focus without reporting a
    // selectionchange. Don't leave an actionable toolbar for the old range.
    cancel();
    bar.hidden=true;
    setScope(false);
  },capture);
  document.addEventListener('focusout',updateScope,capture);
  document.addEventListener('keydown',cancel,capture);
  scroller.addEventListener('scroll',cancel,{signal,passive:true});
  win.addEventListener('resize',cancel,{signal});
  win.addEventListener('blur',()=>{cancel();setScope(false);},{signal});
  signal.addEventListener('abort',()=>{cancel();setScope(false);},{once:true});
  return matches;
}
