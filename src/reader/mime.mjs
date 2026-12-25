import {hasFileSchemeAccess} from '../browser/identity.mjs';
import {normalizePdfUrl} from '../core.mjs';
import {pageFromAnchor} from './model.mjs';

export const mimeApi=api=>api.mimeHandler??globalThis.browser?.mimeHandler;

export async function preferOriginal(api,url){
  if(!normalizePdfUrl(url,{allowSuffixlessOnline:true}))return false;
  try{
    const options=await mimeApi(api)?.getMimeHandlerOptions('application/pdf');
    if(!options||options.enabled===false)return false;
    return !url.startsWith('file:')||await hasFileSchemeAccess(api);
  }catch{return false;}
}

// streamUrl is a single-use browser capability. Never derive it from the
// visible URL or expose it to the library, history or model provider.
export async function pdfStream(api){
  const info=await mimeApi(api)?.getStreamInfo();
  if(!info||info.embedded||info.mimeType!=='application/pdf'||!info.streamUrl||!info.originalUrl||
    !Number.isInteger(info.tabId)||info.tabId<0)throw Error('无法读取 PDF。');
  const {tabId,streamUrl,originalUrl}=info;
  const tab=await api.tabs.get(tabId).catch(()=>null);
  const source=tab?.url?.split('#')[0]===originalUrl.split('#')[0]&&tab.url.includes('#')?tab.url:originalUrl;
  return {tabId,streamUrl,source};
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
