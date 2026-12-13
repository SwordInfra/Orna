import {findTrackedRecord,recordKind,cloudReaderPath} from '../core.mjs';
import {pageProgress,validPage,validOperationTime} from '../pdf-progress.mjs';
export function trackedReaderBook(books,source,scope){
  const book=findTrackedRecord(books,source);
  if(!book||recordKind(book)!=='pdf')return null;
  if(cloudReaderPath(source)&&(!scope||book.cloudReader?.scope!==scope))return null;
  return book;
}
export function readerProgress(book,page,operationAt,now=Date.now()){
  if(!book?.tracked||recordKind(book)!=='pdf'||!validPage(page)||!validOperationTime(operationAt)||
     operationAt>now+1000||operationAt<(book.progress?.operationAt??0)||book.progress?.page===page)return book;
  const next={...book,progress:pageProgress(book.progress,page,operationAt),nativeProgressRestore:'pending'};
  delete next.nativeProgressSample;
  delete next.nativeProgressRestoreSource;
  return next;
}
