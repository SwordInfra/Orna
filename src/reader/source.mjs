import {normalizePdfUrl,recordKind} from '../core.mjs';
import {hasFileSchemeAccess} from '../browser/identity.mjs';
import {notifyReader,preferOriginal} from './mime.mjs';
import {directReaderUrl} from './route.mjs';
import {pageFromAnchor} from './model.mjs';

// Only the stored PDF identity is accepted, never a URL supplied by a reader.
export async function readerSource(book,api){
  if(!book?.tracked||recordKind(book)!=='pdf')return null;
  const url=normalizePdfUrl(book.url,{allowSuffixlessOnline:true});
  if(!url)return null;
  const parsed=new URL(url);
  if(parsed.protocol==='file:')return await hasFileSchemeAccess(api)?{url,kind:'local'}:null;
  return await api.permissions.contains({origins:[parsed.protocol+'//'+parsed.hostname+'/*']})?{url,kind:'online'}:null;
}
export function readerPermissionOrigin(book){
  const url=normalizePdfUrl(book?.url,{allowSuffixlessOnline:true});
  if(!url||!/^https?:/.test(url))return null;
  const parsed=new URL(url);return parsed.protocol+'//'+parsed.hostname+'/*';
}
export function readerFetchOptions(kind,signal){
  return {signal,credentials:kind==='online'?'include':'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer'};
}

// A successful explicit enrollment may switch only that very navigation.
export async function switchEnrolledPdf({api,tab,book,route,allowed,assertActive}){
  if(!tab||!Number.isInteger(tab.id)||!book?.tracked||recordKind(book)!=='pdf'||
     normalizePdfUrl(tab.url,{allowSuffixlessOnline:true})!==book.url||!await allowed())return false;
  await assertActive();
  let current;
  try{current=await api.tabs.get(tab.id);}catch{return false;}
  if(current.url!==tab.url||current.pendingUrl&&current.pendingUrl!==tab.url)return false;
  if(await preferOriginal(api,book.url)){
    // Attach the saved record to the already-open stream. A reload could
    // repeat a POST or invalidate a one-use download.
    return Boolean((await notifyReader(api.runtime,tab.id,'mime-enrolled'))?.accepted);
  }
  const page=pageFromAnchor(tab.url,10000000);
  await assertActive();
  await api.tabs.update(tab.id,{url:directReaderUrl(route.base,book.id,route.accessId,page)});
  return true;
}
