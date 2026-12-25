import {normalizePdfUrl} from '../core.mjs';
// The top-level page never carries a signed URL or a caller-controlled source.
// The record is resolved inside the existing authenticated library controller.
export function directReaderUrl(base,bookId,accessId,page){
  const url=new URL(base);
  url.searchParams.set('record',bookId);
  url.searchParams.set('session',accessId);
  if(Number.isSafeInteger(page)&&page>0)url.hash='page='+page;
  return url.href;
}
export function parseDirectReader(raw,base){
  try{
    const u=new URL(raw),b=new URL(base);
    if(u.protocol!==b.protocol||u.host!==b.host||u.pathname!==b.pathname||u.username||u.password||u.port||
       [...u.searchParams.keys()].length!==2||u.searchParams.getAll('record').length!==1||u.searchParams.getAll('session').length!==1)return null;
    const bookId=u.searchParams.get('record'),accessId=u.searchParams.get('session');
    return /^[A-Za-z0-9_-]{1,128}$/.test(bookId)&&/^[A-Za-z0-9_-]{1,128}$/.test(accessId)?{bookId,accessId}:null;
  }catch{return null;}
}
export const readerPage=(raw,base)=>Boolean(parseDirectReader(raw,base));
export function createCloudReaderHandoffs(now=Date.now){
  const pending=new Map();
  const prune=()=>{for(const [key,value] of pending)if(value.expires<=now())pending.delete(key);};
  const key=(id,access)=>JSON.stringify([id,access]);
  return {
    clear(){pending.clear();},
    put(id,access,source){prune();if(pending.size>=32)pending.delete(pending.keys().next().value);pending.set(key(id,access),{source,expires:now()+30000});},
    take(id,access){prune();const k=key(id,access),value=pending.get(k);pending.delete(k);return value?.source??null;}
  };
}

// Chromium hosts a public MIME handler in an extension frame. It has no
// record/session query string, even when the top-level URL has a fragment.
export function isMimeSender(sender,browser){
  return sender?.id===browser.runtime.id&&sender.url===browser.runtime.getURL('src/reader/reader.html')&&
    Number.isInteger(sender.frameId)&&sender.frameId>=0&&Number.isInteger(sender.tab?.id)&&sender.tab.id>=0;
}
export function mimeRecordUrl(tab,source){
  const canonical=url=>normalizePdfUrl(url,{allowSuffixlessOnline:true});
  const url=canonical(source);
  return url&&canonical(tab?.url)===url&&(!tab.pendingUrl||canonical(tab.pendingUrl)===url)?url:null;
}
