import { recordKind } from './core.mjs';

export const READING_THRESHOLD_SECONDS = 300;
export const READING_STATUSES = Object.freeze(['unread', 'reading', 'finished']);
export const READING_LABELS = Object.freeze({ all:'全部', unread:'待读', reading:'阅读中', finished:'已读' });

export function getReadingStatus(book) {
  if (READING_STATUSES.includes(book.readingStatus)) return book.readingStatus;
  return (book.readSeconds || 0) >= READING_THRESHOLD_SECONDS ? 'reading' : 'unread';
}
export function updateReadingStatus(books, bookId, status, now) {
  if (!READING_STATUSES.includes(status)) throw new Error('阅读状态无效。');
  const index = books.findIndex(book => book.id === bookId && book.tracked === true);
  if (index < 0) throw new Error('记录不存在。');
  const previous = books[index];
  if (previous.readingStatus === status) return books;
  const next = {...previous, readingStatus:status};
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
    (source === 'all' || (source === 'web' ? recordKind(book) === 'web' : recordKind(book) === 'pdf' && book.type === source)) &&
    (!term || (book.title + ' ' + book.url).toLocaleLowerCase().includes(term)));
}
