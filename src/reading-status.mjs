import { recordSource, recordKind } from './core.mjs';
import {validPage} from './pdf-progress.mjs';

export const READING_THRESHOLD_SECONDS = 30;
export const READING_STATUSES = Object.freeze(['unread', 'reading', 'finished']);
export const READING_LABELS = Object.freeze({ all:'全部', unread:'待读', reading:'阅读中', finished:'已读' });

export function getReadingStatus(book) {
  if (book.readingStatus==='reading'||book.readingStatus==='finished') return book.readingStatus;
  // An imported 'unread' is not a permanent override. Only an explicit reset
  // starts a new evidence window; old page/time history remains intact.
  const reset=book.readingStatusReset;
  const timed=(book.readSeconds||0)-(reset?.seconds||0)>=READING_THRESHOLD_SECONDS;
  const advanced=recordKind(book)==='pdf'&&validPage(book.progress?.page)&&book.progress.page>1&&
    (!reset||book.progress.operationAt>reset.at);
  return timed||advanced?'reading':'unread';
}
// Persist the transition, so returning to page one cannot undo reading.
export function promoteReadingStatus(book,previous=book,now=Date.now()){
  if(!book.tracked||book.readingStatus==='reading'||book.readingStatus==='finished'||
    (getReadingStatus(book)!=='reading'&&getReadingStatus(previous)!=='reading'))return book;
  const next={...book,readingStatus:'reading',libraryFieldTimes:{...book.libraryFieldTimes,reading_status:now}};
  delete next.readingStatusReset;
  return next;
}
export function updateReadingStatus(books, bookId, status, now) {
  if (!READING_STATUSES.includes(status)) throw new Error('阅读状态无效。');
  const index = books.findIndex(book => book.id === bookId && book.tracked === true);
  if (index < 0) throw new Error('记录不存在。');
  const previous = books[index];
  if (previous.readingStatus === status && getReadingStatus(previous)===status&&(status!=='unread'||previous.readingStatusReset)) return books;
  const next = {...previous, readingStatus:status};
  if(status==='unread'){
    next.readingStatusReset={at:now,seconds:previous.readSeconds||0};
    next.libraryFieldTimes={...previous.libraryFieldTimes,reading_status:now};
  }else delete next.readingStatusReset;
  if (status === 'finished') next.finishedAt = now;
  else delete next.finishedAt;
  return books.map((book, i) => i === index ? next : book);
}
export function readingStatusCounts(books) {
  const counts = {all:0, unread:0, reading:0, finished:0};
  for (const book of books) {
    if (!book.tracked) continue;
    counts.all++;
    counts[getReadingStatus(book)]++;
  }
  return counts;
}
export function filterReadingRecords(books, {readingView='all',category='all',source='all',search=''} = {}) {
  const term = search.trim().toLocaleLowerCase();
  return books.filter(book => book.tracked === true &&
    (readingView === 'all' || getReadingStatus(book) === readingView) &&
    (category === 'all' || book.shelfId === category) &&
    (source === 'all' || recordSource(book)===source) &&
    (!term || (book.title + ' ' + book.url).toLocaleLowerCase().includes(term)));
}
