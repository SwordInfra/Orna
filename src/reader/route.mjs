import {CLOUD_READER_BASE,normalizePdfUrl} from '../core.mjs';

// A library key locates a PDF. It never grants access to its contents.
const validKey=key=>typeof key==='string'&&/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(key);
export function cloudReaderUrl(key){
  if(!validKey(key))throw Error('Invalid PDF key');
  return CLOUD_READER_BASE+key+'.pdf';
}
export function cloudReaderKey(raw){
  if(typeof raw!=='string'||!raw.startsWith(CLOUD_READER_BASE))return null;
  const path=raw.slice(CLOUD_READER_BASE.length).split('#',1)[0];
  return path.endsWith('.pdf')&&validKey(path.slice(0,-4))?path.slice(0,-4):null;
}

// Owned by a single library session. Retain a bounded lookup for active
// documents, but give each short-lived download URL to the reader only once.
export function createCloudReaderHandoffs(now=Date.now){
  const entries=new Map();
  return {
    clear(){entries.clear();},
    put(key,book,source){
      entries.delete(key);
      if(entries.size>=32)entries.delete(entries.keys().next().value);
      entries.set(key,{id:book.id,createdAt:book.firstOpenedAt??0,source,expires:now()+30000});
    },
    id(key){return entries.get(key)?.id;},
    pending(key){
      const entry=entries.get(key);
      return !!entry?.source&&entry.expires>now();
    },
    take(key,book){
      const entry=entries.get(key);
      if(!entry||entry.id!==book.id||entry.createdAt!==(book.firstOpenedAt??0))return null;
      const source=entry.source;
      delete entry.source;
      return entry.expires>now()?source??null:null;
    }
  };
}

export function isMimeSender(sender,browser){
  return sender?.id===browser.runtime.id&&sender.url===browser.runtime.getURL('src/reader/reader.html')&&
    Number.isInteger(sender.frameId)&&sender.frameId>=0&&Number.isInteger(sender.tab?.id)&&sender.tab.id>=0;
}
export function mimeRecordUrl(tab,source){
  const canonical=url=>normalizePdfUrl(url,{allowSuffixlessOnline:true});
  const url=canonical(source);
  return url&&canonical(tab?.url)===url&&(!tab.pendingUrl||canonical(tab.pendingUrl)===url)?url:null;
}
