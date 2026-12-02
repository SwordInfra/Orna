import {normalizePdfUrl,recordKind} from '../core.mjs';
import {createRecordStore} from '../record-store.mjs';
import {pageProgress,validPage} from '../pdf-progress.mjs';

// Called from the background's serialized queue. Estimated pages never use
// this route: only explicit user confirmation can publish a page.
export function createSafariProgressWriter(api,{now=Date.now,onChanged=()=>{}}={}){
  const records=createRecordStore(api.storage.local);
  async function confirm(message,sender){
    const {type,bookId,page,pageCount,expectedRevision,expectedPage}=message;
    if(type!=='confirm-page'||typeof bookId!=='string'||!bookId||
      !validPage(pageCount)||!validPage(page)||page>pageCount||
      !(expectedRevision===null||Number.isSafeInteger(expectedRevision)&&expectedRevision>=0)||
      !(expectedPage===null||validPage(expectedPage)))throw Error('Invalid confirmed PDF page');
    if(sender?.id!==api.runtime.id||sender.frameId!==0||!Number.isInteger(sender.tab?.id)||!sender.url||
      sender.tab.url!==sender.url)throw Error('Invalid PDF message sender');
    const tab=await api.tabs.get(sender.tab.id);
    if(tab?.id!==sender.tab.id||tab.url!==sender.url||tab.pendingUrl||tab.status!=='complete'||!tab.active)
      throw Error('PDF tab changed');
    const book=await records.get(bookId);
    // Signed URL aliases need account-bound validation in a subsequent PR.
    const url=normalizePdfUrl(tab.url,{allowSuffixlessOnline:true});
    if(!url||!book?.tracked||recordKind(book)!=='pdf'||book.url!==url)
      throw Error('PDF record is no longer available');
    if((book.progress?.updatedAt??null)!==expectedRevision||(book.progress?.page??null)!==expectedPage)
      throw Error('Reading progress changed; restart the experiment');
    const progress=pageProgress(book.progress,page,now());
    const next={...book,progress};
    delete next.nativeProgressRestore;delete next.nativeProgressRestoreSource;delete next.nativeProgressSample;
    await records.update(next,book);
    if(progress!==book.progress)onChanged([book],[next]);
    return {progress};
  }
  return {confirm};
}
