import {categoryDisplayName,t} from './i18n.mjs';
import {compareRecords,paginateRecords} from './record-pagination.mjs';
import {recordIcon} from './record-presentation.mjs';
import {homeCover,recentReadingAt,renderHomeBooks} from './recent-reading.mjs';

// Keep the three leading books in the same order as the detail view without
// sorting every category on the home page.
function preview(books){
  const front=[];
  for(const book of books){
    const i=front.findIndex(other=>compareRecords(book,other,recentReadingAt)<0);
    if(i<0&&front.length===3)continue;
    front.splice(i<0?front.length:i,0,book);
    if(front.length>3)front.pop();
  }
  return front;
}

export function installCategoryShelves(root){
  const doc=root.ownerDocument;
  let groups=[],options,expanded=false,selected=null,page=1;
  // An expanded category list may contain hundreds of shelves. Read covers
  // for the initial row and for additional stacks as they approach the viewport.
  const pending=new Map();
  const Observer=doc.defaultView.IntersectionObserver;
  const observer=Observer&&new Observer(entries=>{
    for(const {target,isIntersecting} of entries){
      if(!isIntersecting||!pending.has(target))continue;
      observer.unobserve(target);
      pending.get(target)();
      pending.delete(target);
    }
  },{rootMargin:'180px 0px'});
  function el(tag,cls='',label=''){
    const node=doc.createElement(tag);
    node.className=cls;
    node.textContent=label;
    return node;
  }
  function button(cls,action){
    const node=el('button',cls);
    node.type='button';
    node.onclick=action;
    return node;
  }
  function openShelf(event){
    selected=event.currentTarget.dataset.shelf;
    page=1;
    render();
    root.querySelector('.shelf-breadcrumb button').focus();
  }
  function showStacks(header){
    header.append(el('h2','',t('分类书架')));
    if(groups.length>4){
      const more=button('shelf-all',()=>{
        expanded=!expanded;
        render();
        root.querySelector('.shelf-all').focus({preventScroll:true});
      });
      more.setAttribute('aria-expanded',String(expanded));
      more.append(expanded?t('收起'):t('查看全部'),recordIcon(doc,expanded?'chevronUp':'chevronRight'));
      header.append(more);
    }
    const covers=new Map([...root.querySelectorAll('.shelf-fan .o-cover')].map(c=>[c.dataset.coverId,c]));
    // Keep the scroll and pointer target attached across background refreshes.
    const grid=root.querySelector('.shelf-grid')||el('div','shelf-grid');
    const stacks=new Map([...grid.children].map(b=>[b.dataset.shelf,b]));
    const visible=expanded?groups:groups.slice(0,4);
    visible.forEach(({id,name,books},i)=>{
      const stack=stacks.get(id)||button('shelf-stack',openShelf);
      stack.dataset.shelf=id;
      stack.title=name;
      const fan=el('span','shelf-fan'),meta=el('span','shelf-meta');
      const top=preview(books);
      function mount(){
        const art=[3,5,0,4],start=i%art.length;
        const available=[...art.slice(start),...art.slice(0,start)]
          .filter(a=>!top.some(b=>options.coverArt?.get(b.id)===a));
        // Back covers come first in paint order.
        for(const book of top){
          const fallback=options.coverArt?.get(book.id)??available.shift();
          const cover=homeCover(root,book,fallback,options,covers.get(book.id));
          cover.dataset.coverId=book.id;
          fan.insertBefore(cover,fan.lastChild);
        }
      }
      if(i<4||!observer||top.some(b=>covers.has(b.id)))mount();
      else{pending.set(fan,mount);observer.observe(fan);}
      meta.append(el('strong','',name),el('span','',t('{0} 本',books.length)));
      stack.replaceChildren(fan,meta);
      if(grid.children[i]!==stack)grid.insertBefore(stack,grid.children.item(i));
    });
    while(grid.childElementCount>visible.length)grid.lastElementChild.remove();
    if(grid.parentNode===root)root.firstElementChild.replaceWith(header);
    else root.replaceChildren(header,grid);
  }
  function showBooks(header,group){
    const breadcrumb=el('div','shelf-breadcrumb');
    const back=button('',()=>{
      selected=null;
      render();
      [...root.querySelectorAll('.shelf-stack')].find(b=>b.dataset.shelf===group.id)?.focus();
    });
    back.append(recordIcon(doc,'arrowLeft'),t('分类书架'));
    const title=el('h2','',group.name);
    title.title=group.name;
    breadcrumb.append(back,title,el('span','',t('{0} 本',group.books.length)));
    header.append(breadcrumb);
    const result=paginateRecords(group.books,page,4,recentReadingAt);
    page=result.page;
    if(result.totalPages>1){
      const pager=el('div','shelf-pager');
      pager.append(el('span','',page+' / '+result.totalPages));
      for(const step of [-1,1]){
        const target=page+step;
        const control=button('',()=>{
          page=target;render();
          const controls=root.querySelectorAll('.shelf-pager button');
          const next=controls[step<0?0:1];
          (next.disabled?root.querySelector('.shelf-pager button:enabled'):next).focus({preventScroll:true});
        });
        control.disabled=target<1||target>result.totalPages;
        control.setAttribute('aria-label',step<0?t('上一页'):t('下一页'));
        control.append(recordIcon(doc,step<0?'chevronLeft':'chevronRight'));
        pager.append(control);
      }
      header.append(pager);
    }
    let body=root.querySelector('.shelf-books');
    if(body)root.firstElementChild.replaceWith(header);
    else{
      body=el('div','activity-panel shelf-books');
      root.replaceChildren(header,body);
    }
    renderHomeBooks(body,result.items.map(book=>({book})),options);
  }
  function render(){
    observer?.disconnect();
    pending.clear();
    const header=el('div','activity-header');
    const group=groups.find(g=>g.id===selected);
    if(group){showBooks(header,group);return;}
    selected=null;
    if(groups.length<=4)expanded=false;
    root.hidden=groups.length===0;
    if(root.hidden)root.replaceChildren();
    else showStacks(header);
  }
  return (categories,records,bookOptions={})=>{
    const focused=doc.activeElement;
    const keepFocus=root.contains(focused);
    options=bookOptions;
    const byId=new Map(categories.map(c=>[c.id,{id:c.id,name:categoryDisplayName(c),books:[]}]));
    for(const book of records){
      if(book.tracked===true&&book.id)byId.get(book.shelfId)?.books.push(book);
    }
    groups=[...byId.values()].filter(g=>g.books.length);
    render();
    if(keepFocus&&doc.activeElement!==focused){
      const same=[...root.querySelectorAll('button:enabled')].find(b=>
        b.dataset.shelf===focused.dataset.shelf&&b.dataset.book===focused.dataset.book&&
        b.className===focused.className&&b.getAttribute('aria-label')===focused.getAttribute('aria-label'));
      same?.focus({preventScroll:true});
    }
  };
}
