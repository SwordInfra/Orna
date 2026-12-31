// Reuse the Reader's search index and return stack. Only display the
// active query. No excerpts or search terms go through the native bridge.
export function continuousFind({getView,signal,locale}){
  const el=id=>document.getElementById('find-'+id);
  const controls=el('controls'),results=el('results'),status=el('status');
  const prev=el('prev'),next=el('next'),end=el('end');
  const [show,done]=({
    'zh-CN':['查看搜索摘录','结束查找并留在此处'],
    'zh-TW':['查看搜尋摘錄','結束搜尋並留在此處'],
    ja:['検索結果を表示','この位置で検索を終了'],
    en:['Show search results','End search and stay here']
  })[locale];
  end.setAttribute('aria-label',done);
  for(const [button,id] of [[prev,'search-prev'],[next,'search-next']])
    button.setAttribute('aria-label',document.getElementById(id).getAttribute('aria-label'));
  prev.addEventListener('click',()=>getView().findNext(-1),{signal});
  next.addEventListener('click',()=>getView().findNext(1),{signal});
  end.addEventListener('click',()=>getView().endFind(),{signal});
  results.addEventListener('click',()=>{
    getView().showFindResults();
    const hits=document.getElementById('hits');
    const current=hits.querySelector('[aria-current=true]');
    if(current)current.scrollIntoView({block:'nearest'});
    else hits.scrollTop=0;
  },{signal});
  document.addEventListener('keydown',event=>{
    if(event.key!=='Enter'||event.isComposing||event.keyCode===229||event.defaultPrevented||
      event.ctrlKey||event.metaKey||event.altKey||controls.hidden||
      event.target.closest?.('button,input,select,textarea,[contenteditable=true]')||
      document.querySelector('dialog[open],.reader-panel:not([hidden]),.reading-sheet:not([hidden])'))return;
    event.preventDefault();
    getView().findNext(event.shiftKey?-1:1);
  },{signal});
  return ({query,index,total,busy})=>{
    controls.hidden=index<0;
    const hits=document.getElementById('hits');
    hits.querySelector('[aria-current]')?.removeAttribute('aria-current');
    hits.children[index]?.setAttribute('aria-current','true');
    el('query').textContent=index<0?'':query;
    results.setAttribute('aria-label',index<0?show:show+' · '+query);
    status.setAttribute('aria-busy',String(busy));
    el('index').textContent=index<0?'':String(index+1);
    el('total').textContent=index<0?'':' / '+total;
    prev.disabled=next.disabled=total<2;
  };
}
