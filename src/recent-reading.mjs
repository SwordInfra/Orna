import {recordKind,recordLabel} from './core.mjs';
import {getReadingStatus,READING_LABELS} from './reading-status.mjs';
import {getLocale,t,translateError} from './i18n.mjs';
import {validPage,validOperationTime} from './pdf-progress.mjs';
import {pdfPageInfo,pdfPageLabel,recordIcon,createGuideButton} from './record-presentation.mjs';

// Enrollment seeds both timestamps. A later open or actual reading evidence
// distinguishes it from reading. A cloud pull can change updatedAt by itself.
export function recentReadingAt(book){
  if(book.tracked!==true)return 0;
  const opened=validOperationTime(book.lastOpenedAt)?book.lastOpenedAt:0;
  const position=recordKind(book)==='pdf'&&validPage(book.progress?.page)?book.progress:null;
  const operation=validOperationTime(position?.operationAt)?position.operationAt:0;
  const read=opened>(book.firstOpenedAt||0)||book.readSeconds>0||position?.page>1;
  return Math.max(read?opened:0,operation);
}

// Keep only the four visible records, without sorting or copying the library.
function recentBooks(books){
  const recent=[];
  for(const book of books){
    const at=recentReadingAt(book);
    if(!at||!book.id)continue;
    const index=recent.findIndex(item=>at>item.at||(at===item.at&&String(book.id).localeCompare(String(item.book.id))<0));
    if(index<0&&recent.length===4)continue;
    recent.splice(index<0?recent.length:index,0,{book,at});
    if(recent.length>4)recent.pop();
  }
  return recent;
}

export function relativeTime(at,now){
  const minutes=Math.floor((now-at)/60000);
  if(minutes<1)return t('刚刚');
  const midnight=time=>new Date(time).setHours(0,0,0,0);
  const days=Math.round((midnight(now)-midnight(at))/86400000);
  const locale=getLocale(),format=new Intl.RelativeTimeFormat(locale,{numeric:'auto',style:'short'});
  const label=days>0?format.format(-days,'day'):minutes<60?format.format(-minutes,'minute'):format.format(-Math.floor(minutes/60),'hour');
  return locale==='zh-CN'?label.replace(/(\d)(?=分钟|小时|天)/,'$1 '):label;
}

const coverKeys=new WeakMap();
async function displayCover(root,cover,book,loadCover){
  const url=await loadCover(book);
  if(!url)return;
  if(!root.isConnected||!root.contains(cover)){URL.revokeObjectURL(url);return;}
  const image=root.ownerDocument.createElement('img');
  image.alt='';
  const fallback=cover.firstChild;
  image.onload=()=>URL.revokeObjectURL(url);
  image.onerror=()=>{URL.revokeObjectURL(url);cover.replaceChildren(fallback);};
  image.src=url;
  cover.replaceChildren(image);
}

// The shelf stacks and both sets of book buttons share the same thumbnail
// lifetime. Only reuse a mounted image when its record and cache key match.
export function homeCover(root,book,art,{coverStatuses={},loadCover,coverArt},cover){
  const doc=root.ownerDocument,status=coverStatuses[book.id],title=book.title||t(recordLabel(book));
  const key=JSON.stringify([book.id,book.url,book.cloudPdfMetadata?.coverId,status,title]);
  if(!cover||coverKeys.get(cover)!==key){
    cover=doc.createElement('span');cover.className='o-cover';cover.setAttribute('aria-hidden','true');
    const lettering=doc.createElement('span');
    lettering.className='o-lettering';lettering.textContent=title;
    if(/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{1,5}$/u.test(title))lettering.classList.add('is-stacked');
    cover.append(lettering);
    coverKeys.set(cover,key);
    if(loadCover)void displayCover(root,cover,book,loadCover).catch(()=>{});
  }
  // Reuse the same fallback illustration everywhere this record appears.
  art=coverArt?.get(book.id)??art;
  coverArt?.set(book.id,art);
  cover.dataset.art=String(art);
  cover.style.setProperty('--x',art%3*50+'%');
  cover.style.setProperty('--y',art<3?'0%':'100%');
  return cover;
}

export function renderRecentReading(root,books,options={}){
  const entries=recentBooks(books);
  renderHomeBooks(root,entries,options);
  if(!entries.length&&options.onGuide)root.querySelector('.o-empty').append(createGuideButton(root.ownerDocument,options.onGuide));
}

export function renderHomeBooks(root,entries,options){
  const {coverStatuses={},opening=new Set(),onOpen,onError,now=Date.now()}=options;
  const doc=root.ownerDocument;
  function span(className,text){
    const node=doc.createElement('span');
    if(className)node.className=className;
    if(text!==undefined)node.textContent=text;
    return node;
  }
  // Preserve a pending open when cloud progress changes the order of the cards.
  const previous=new Map([...root.querySelectorAll('button[data-book]')].map(node=>[node.dataset.book,node]));
  const buttons=entries.map(({book,at},index)=>{
    const button=previous.get(book.id)||doc.createElement('button'),status=coverStatuses[book.id];
    let cover=button.querySelector('.o-cover');
    button.replaceChildren();
    const pdf=recordKind(book)==='pdf',title=book.title||t(recordLabel(book));
    const label=pdf?pdfPageLabel(book,status):'';
    const {total,page,observed}=pdf?pdfPageInfo(book,status):{};
    const percent=total?Math.round((observed?page:0)/total*100)+'%':'';
    const lead=at!==undefined&&index===0;
    button.type='button';
    button.className=lead?'o-lead':at!==undefined?'o-tile o-mini':'o-tile';
    button.dataset.book=book.id;
    button.title=[title,label].filter(Boolean).join(' · ');
    button.setAttribute('aria-label',t('继续阅读')+' · '+button.title);
    button.onclick=async()=>{
      if(button.disabled||!button.isConnected||opening.has(book.id))return;
      opening.add(book.id);
      button.disabled=true;
      try{await onOpen(book);}
      catch(error){if(button.isConnected)onError(t('无法打开文件：{0}',translateError(error)));}
      finally{opening.delete(book.id);button.disabled=false;}
    };

    if(lead){
      const time=span('o-time'),cta=span('o-cta');
      time.append(recordIcon(doc,'history'),relativeTime(at,now));
      cta.append(recordIcon(doc,'book'),t('继续阅读'));
      button.append(time,span('o-feature-name',title));
      if(pdf){
        const progress=span('o-feature-progress'),pages=span('o-pages');
        pages.append(span('',label));progress.append(pages);
        if(percent){
          const value=doc.createElement('b'),track=span('o-track'),fill=doc.createElement('i');
          value.textContent=percent;pages.append(value);
          fill.style.width=percent;track.append(fill);progress.append(track);
        }
        button.append(progress);
      }
      button.append(cta);
    }else{
      // An open shelf can refresh without rendering its stack first.
      const art=at===undefined&&cover?Number(cover.dataset.art):[3,0,5,4][at===undefined?index:index-1];
      cover=homeCover(root,book,art,options,cover);
      const detail=span('o-book-detail');
      if(at===undefined){
        const state=getReadingStatus(book);
        detail.textContent=state==='finished'?t('已读完'):state==='unread'?t('待读'):percent||label||t(READING_LABELS[state]);
      }else{
        detail.append(span('o-book-time',relativeTime(at,now)));
        const caption=book.readingStatus==='finished'?t('已读完'):percent||label;
        if(caption)detail.append(doc.createElement('i'),span('o-book-progress',caption));
      }
      button.append(cover,span('o-book-name',title),detail);
    }
    return button;
  });
  if(!buttons.length)root.replaceChildren(span('o-empty',t('还没有最近阅读的记录。')));
  else if(buttons.length!==root.children.length||buttons.some((button,i)=>button!==root.children[i])){
    const focused=doc.activeElement;
    root.replaceChildren(...buttons);
    if(buttons.includes(focused))focused.focus({preventScroll:true});
  }
}
