import {t} from './i18n.mjs';
import {recordKind,recordLabel} from './core.mjs';
import {createPdfCloudIcon} from './pdf-storage-ui.mjs';
import {createPdfProgress} from './record-presentation.mjs';
import {createReadingStatusLabel} from './reading-status-ui.mjs';

// Purely device-local UI preference; never part of an account's record data.
export const RECORD_VIEW_KEY='orna.recordView';
export const CARD_PAGE_SIZE=24;
export function installRecordView(group,storage,onChange){
  let value='list';
  try{if(storage.getItem(RECORD_VIEW_KEY)==='grid')value='grid';}catch{}
  const buttons=[...group.querySelectorAll('[data-record-view]')];
  const update=()=>buttons.forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.recordView===value)));
  for(const button of buttons)button.addEventListener('click',()=>{
    const next=button.dataset.recordView;
    if(next===value)return;
    value=next;
    try{storage.setItem(RECORD_VIEW_KEY,value);}catch{}
    update();
    onChange(value);
  });
  update();
  return {get value(){return value;}};
}

function element(doc,tag,className,content=''){
  const node=doc.createElement(tag);node.className=className;node.textContent=content;return node;
}
export function createCardMetadata(doc,book,coverStatus,{category,pdfStorageStatus,onRetry}={}){
  const source=element(doc,'div','card-source');
  const cloud=createPdfCloudIcon(doc,book,pdfStorageStatus,t,onRetry);
  if(cloud)source.append(cloud);
  source.append(element(doc,'span','source-tag',t(recordLabel(book))));
  const progress=element(doc,'div','card-progress');
  if(recordKind(book)==='pdf'){
    const {line,track}=createPdfProgress(doc,book,coverStatus);
    progress.append(line);
    if(track)progress.append(track);
  }else{
    let domain='';
    try{domain=new URL(book.url).hostname;}catch{}
    const text=element(doc,'span','card-domain',domain);
    text.title=book.url||'';
    progress.append(text);
  }
  const footer=element(doc,'div','card-footer');
  const label=element(doc,'span','card-category',category||t('未分类'));
  label.title=label.textContent;
  footer.append(label,createReadingStatusLabel(doc,book));
  return {source,progress,footer};
}
