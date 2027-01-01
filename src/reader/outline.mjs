// Plain semantic lists, independent disclosure and destination buttons.
// Opening a chapter never navigates; selecting it never collapses its children.
export function createReaderOutline(root,items,{jump,translate=x=>x}){
  const doc=root.ownerDocument,sections=[];
  let selected=null;
  root.replaceChildren();
  function append(items,parent,ancestors=[],depth=0){
    for(const item of items){
      const li=doc.createElement('li'),row=doc.createElement('div');
      row.className='outline-row';row.style.setProperty('--depth',Math.min(depth,12));
      const branch=item.children.length>0;
      let disclosure;
      if(branch){
        const expand=doc.createElement('button'),group=doc.createElement('ul');
        expand.type='button';expand.className='outline-expand';
        const setOpen=open=>{
          group.hidden=!open;expand.setAttribute('aria-expanded',String(open));
          expand.setAttribute('aria-label',translate(open?'折叠章节':'展开章节')+'：'+item.title);
        };
        expand.onclick=()=>setOpen(group.hidden);
        setOpen(false);disclosure={setOpen,group};
        row.append(expand);li.append(row,group);
      }else{
        const spacer=doc.createElement('span');spacer.className='outline-spacer';spacer.setAttribute('aria-hidden','true');
        row.append(spacer);li.append(row);
      }
      const label=doc.createElement(item.page?'button':'span');
      label.className=item.page?'outline-link':'outline-heading';label.textContent=item.title;
      if(item.page){label.type='button';label.setAttribute('data-destination',String(item.page));label.onclick=()=>jump(item.page);sections.push({page:item.page,label,ancestors,depth});}
      row.append(label);parent.append(li);
      if(disclosure)append(item.children,disclosure.group,[...ancestors,disclosure],depth+1);
    }
  }
  append(items,root);
  function sectionAt(page){
    let next=null;
    for(const s of sections)if(s.page<=page&&(!next||s.page>next.page||s.page===next.page&&s.depth>=next.depth))next=s;
    return next;
  }
  return {titleAt:page=>sectionAt(page)?.label.textContent,select(page){
    const next=sectionAt(page);
    if(next===selected)return;
    selected?.label.removeAttribute('aria-current');selected=next;
    if(next){for(const a of next.ancestors)a.setOpen(true);next.label.setAttribute('aria-current','location');}
  }};
}
