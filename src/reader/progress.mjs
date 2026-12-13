import {recordKind} from '../core.mjs';
import {pageProgress,validPage,validOperationTime} from '../pdf-progress.mjs';
export function readerProgress(book,page,operationAt,now=Date.now()){
  if(!book?.tracked||recordKind(book)!=='pdf'||!validPage(page)||!validOperationTime(operationAt)||
     operationAt>now+1000||operationAt<(book.progress?.operationAt??0)||book.progress?.page===page)return book;
  const next={...book,progress:pageProgress(book.progress,page,operationAt),nativeProgressRestore:'pending'};
  delete next.nativeProgressSample;
  delete next.nativeProgressRestoreSource;
  return next;
}
