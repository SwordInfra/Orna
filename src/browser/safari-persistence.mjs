import {cloudReaderPath,matchTrackedPdfTab} from '../core.mjs';
import {createRecordStore} from '../record-store.mjs';
import {pageProgress,validPage} from '../pdf-progress.mjs';
import {validSafariCheckpoints} from './safari-auto.mjs';
const sessionKey=id=>'safariAutoProgress:'+id;
const SESSION_AGE=12*60*60*1000;

// Called from the background's serialized queue. Automatic estimates are
// accepted only in a reader-verified, explicitly enabled experiment.
export function createSafariProgressWriter(api,{now=Date.now,onChanged=()=>{},getScope=async()=>null}={}){
  const records=createRecordStore(api.storage.local);
  const sessions=api.storage.session;
  const revoke=async tabId=>{if(sessions)await sessions.remove(sessionKey(tabId));};
  async function confirm(message,sender){
    const {type,bookId,page,pageCount,expectedRevision,expectedPage,sessionId}=message;
    const auto=type==='auto-page'||type==='enable-auto'||type==='disable-auto';
    if(!['confirm-page','auto-page','enable-auto','disable-auto'].includes(type)||typeof bookId!=='string'||!bookId||
      !validPage(pageCount)||!validPage(page)||page>pageCount||
      !(expectedRevision===null||Number.isSafeInteger(expectedRevision)&&expectedRevision>=0)||
      !(expectedPage===null||validPage(expectedPage)))throw Error('Invalid confirmed PDF page');
    if(sender?.id!==api.runtime.id||sender.frameId!==0||!Number.isInteger(sender.tab?.id)||!sender.url||
      sender.tab.url!==sender.url)throw Error('Invalid PDF message sender');
    const tab=await api.tabs.get(sender.tab.id);
    if(tab?.id!==sender.tab.id||tab.url!==sender.url||tab.pendingUrl||tab.status!=='complete'||!tab.active)
      throw Error('PDF tab changed');
    if(auto&&(!sessions||typeof sessionId!=='string'||!/^[A-Za-z0-9_-]{16,128}$/.test(sessionId)))throw Error('Invalid automatic capture session');
    const key=sessionKey(tab.id);
    const session=auto?(await sessions.get(key))[key]:null;
    if(type==='disable-auto'){
      if(session?.sessionId===sessionId)await revoke(tab.id);
      return {enabled:false};
    }
    const alias=cloudReaderPath(tab.url);
    const scope=auto||alias?await getScope():null;
    const book=await records.get(bookId);
    if(!matchTrackedPdfTab(book?[book]:[],tab,scope)||(alias&&message.readerScope!==scope))
      throw Error('PDF record is no longer available');
    if((book.progress?.updatedAt??null)!==expectedRevision||(book.progress?.page??null)!==expectedPage)
      throw Error('Reading progress changed; restart the experiment');
    if(type==='enable-auto'){
      if(alias&&await getScope()!==scope)throw Error('Account changed');
      if(!validSafariCheckpoints(message.checkpoints,pageCount)||message.checkpoints[1].page!==page)throw Error('Verify two separated PDF pages first');
      await sessions.set({[key]:{sessionId,bookId,url:tab.url,documentId:sender.documentId??null,pageCount,scope,expiresAt:now()+SESSION_AGE}});
      return {enabled:true};
    }
    if(type==='auto-page'){
      if(!session||session.sessionId!==sessionId||session.bookId!==bookId||session.url!==tab.url||
        session.documentId!==(sender.documentId??null)||session.pageCount!==pageCount||
        session.scope!==scope||session.expiresAt<=now())throw Error('Automatic capture session expired or changed');
    }
    if((auto||alias)&&await getScope()!==scope)throw Error('Account changed');
    const progress=pageProgress(book.progress,page,now());
    const next={...book,progress};
    delete next.nativeProgressRestore;delete next.nativeProgressRestoreSource;delete next.nativeProgressSample;
    await records.update(next,book);
    if(progress!==book.progress)onChanged([book],[next]);
    return {progress};
  }
  return {confirm,revoke};
}
