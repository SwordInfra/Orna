import {describeRecordUrl,normalizePdfUrl,recordKind} from '../core.mjs';
import {mimeRecordUrl} from './route.mjs';
import {pageFromAnchor} from './model.mjs';

export const mimeApi=api=>api.mimeHandler??globalThis.browser?.mimeHandler;

// Enrollment attaches to the live response without replaying the request.
export async function bindEnrolledPdf({api,tab,book,assertActive}){
  if(!Number.isInteger(tab?.id)||!book?.tracked||recordKind(book)!=='pdf'||!book.url||
     mimeRecordUrl(tab,book.url)!==book.url)return false;
  const current=await api.tabs.get(tab.id).catch(()=>null);
  if(current?.url!==tab.url||mimeRecordUrl(current,book.url)!==book.url)return false;
  await assertActive();
  return Boolean((await notifyReader(api.runtime,tab.id,'mime-enrolled'))?.accepted);
}

// streamUrl is a single-use browser capability. Never derive it from the
// visible URL or expose it to the library, history or model provider.
export async function pdfStream(api,onSource){
  const info=await mimeApi(api)?.getStreamInfo();
  if(!info||info.embedded||info.mimeType!=='application/pdf'||!info.streamUrl||!info.originalUrl||
    !Number.isInteger(info.tabId)||info.tabId<0)throw Error('无法读取 PDF。');
  const {tabId,streamUrl,originalUrl}=info;
  // The tab lookup only restores the fragment. The validated response URL
  // is already sufficient for the background's independent route checks.
  onSource?.(originalUrl);
  const tab=await api.tabs.get(tabId).catch(()=>null);
  const source=tab?.url?.split('#')[0]===originalUrl.split('#')[0]&&tab.url.includes('#')?tab.url:originalUrl;
  return {tabId,streamUrl,source,etag:streamTag(info)};
}

// Only a strong validator from this live, complete HTTP response can
// identify reusable bytes. File paths and modification times are ambiguous.
function streamTag({responseHeaders,originalUrl}){
  if(!responseHeaders||!/^https?:\/\//i.test(originalUrl))return;
  try{
    const headers=new Headers(responseHeaders),tag=headers.get('etag');
    if(!/^"[!#-~\x80-\xff]*"$/.test(tag)||headers.has('content-range')||
       /\bno-store\b/i.test(headers.get('cache-control'))||headers.get('vary')?.includes('*'))return;
    return tag;
  }catch{/* Unknown response headers cannot authorize reuse. */}
}

// A handler frame cannot edit the outer document's history. Remember only
// the consumed page and shelf binding for this tab, never the source URL.
export function streamAnchor(source,accessId,record,storage){
  const page=pageFromAnchor(source,Number.MAX_SAFE_INTEGER);
  const key='orna-opening-page',stamp=JSON.stringify([accessId,record.recordId,record.createdAt,page]);
  let painted=false,confirmed=page===record.page;
  try{
    if(!page)storage.removeItem(key);
    else if(storage.getItem(key)===stamp)return {source:source.split('#')[0]};
  }catch{/* Storage may be unavailable for this origin. */}
  function settle(){
    if(page&&painted&&confirmed)try{storage.setItem(key,stamp);}catch{}
  }
  return {source,painted(){painted=true;settle();},confirmed(){confirmed=true;settle();}};
}

export async function notifyReader(runtime,tabId,type){
  try{return await runtime.sendMessage({namespace:'orna-reader',type,tabId});}
  catch{return null;}
}

// A download endpoint can serve either a website or a PDF. Probe only an
// ambiguous current tab, never a pasted URL, and never broadcast its URL.
export async function describeCurrentTab(api,tab,accessId){
  const target=describeRecordUrl(tab?.url||tab?.pendingUrl);
  if(target?.kind!=='web'||!accessId||!mimeApi(api)||!Number.isInteger(tab.id)||!mimeRecordUrl(tab,tab.url))return target;
  const live=await notifyReader(api.runtime,tab.id,'mime-source');
  if(live?.tabId!==tab.id||live.accessId!==accessId)return target;
  const url=mimeRecordUrl(tab,live.sourceUrl);
  return url?{kind:'pdf',url}:target;
}
