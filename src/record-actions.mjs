import {t} from './i18n.mjs';
import {cloudStoredLocal} from './core.mjs';

// The cover overlay is a sibling of the artwork, not its parent: cover
// generation/authorization buttons remain independent interactive controls.
export function createRecordReadActions(doc, book, cover, onOpen, {compact=false,pdfStorageStatus}={}) {
  const label=t(book.url||cloudStoredLocal(book,pdfStorageStatus)?'阅读':'重新关联 PDF');
  let opening=false;
  const run=async()=>{
    if(opening)return;
    opening=true;
    try{await onOpen();}finally{opening=false;}
  };
  const coverLink=doc.createElement('div');
  coverLink.className='cover-read-wrap';
  const shortcut=doc.createElement('button');
  shortcut.type='button';
  shortcut.className='cover-read';
  shortcut.setAttribute('aria-label',label+' · '+book.title);
  shortcut.title=label;
  const icon=doc.createElement('span');
  icon.className='cover-read-icon';
  icon.textContent='↗';
  icon.setAttribute('aria-hidden','true');
  shortcut.append(icon);
  if(!compact){
    const caption=doc.createElement('span');
    caption.textContent=label;
    shortcut.append(caption);
  }
  coverLink.append(cover,shortcut);
  const button=doc.createElement('button');
  button.type='button';
  button.className=compact?'record-read compact-open':'primary small-button record-read';
  button.textContent=label;
  button.setAttribute('aria-label',label+' · '+book.title);
  shortcut.addEventListener('click',run);
  button.addEventListener('click',run);
  return {coverLink,button,open:run};
}
