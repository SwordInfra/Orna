import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizePdfUrl, classifyPdfUrl, deriveBookTitle, enrollBook, touchTrackedBook, addReadingSeconds } from '../src/core.mjs';

const online = 'https://example.org/reader/Guide.PDF?download=1#page=4';
const local = 'file:///Users/demo/Documents/My%20Book.pdf#page=12';

test('normalizes and classifies both online and local PDF URLs without fragments', () => {
  assert.equal(normalizePdfUrl(online), 'https://example.org/reader/Guide.PDF?download=1');
  assert.equal(normalizePdfUrl(local), 'file:///Users/demo/Documents/My%20Book.pdf');
  assert.equal(classifyPdfUrl(local), 'local');
  assert.equal(classifyPdfUrl(online), 'online');
  assert.equal(normalizePdfUrl('https://example.org/home'), null);
  assert.equal(normalizePdfUrl('chrome://settings'), null);
});

test('does not add an untracked PDF or legacy automatic book on visit', () => {
  const books = [{ url: normalizePdfUrl(online), readSeconds: 3, openCount: 1 }];
  assert.deepEqual(touchTrackedBook([], online, 12345), []);
  assert.deepEqual(touchTrackedBook(books, online, 12345), books);
  assert.deepEqual(addReadingSeconds(books, online, 30), books);
});

test('explicit enrollment creates exactly one tracked book for both sources', () => {
  let books = [];
  let outcome = enrollBook(books, { url: online, title: 'The Guide' }, 5000, 'reading');
  assert.equal(outcome.book.type, 'online');
  assert.equal(outcome.book.tracked, true);
  assert.equal(outcome.book.title, 'The Guide');
  assert.equal(outcome.books.length, 1);
  books = outcome.books;
  outcome = enrollBook(books, { url: online, title: 'The Guide' }, 6000, 'reading');
  assert.equal(outcome.added, false);
  assert.equal(outcome.books.length, 1);
  outcome = enrollBook(books, { url: local, title: 'Local Book' }, 7000, 'reading');
  assert.equal(outcome.book.type, 'local');
  assert.equal(outcome.books.length, 2);
});

test('tracked only: revisit and reading time are updated after enrollment', () => {
  const before = enrollBook([], { url: online, title: 'Guide' }, 1000, 'reading').books;
  const touched = touchTrackedBook(before, online, 40000);
  assert.equal(touched[0].openCount, undefined);
  assert.equal(touched[0].lastOpenedAt, 40000);
  const updated = addReadingSeconds(touched, online, 15);
  assert.equal(updated[0].readSeconds, 15);
  assert.deepEqual(addReadingSeconds(updated, local, 15), updated);
});

test('title fallback for local path and online PDF', () => {
  assert.equal(deriveBookTitle({ title: '' }, local), 'My Book');
  assert.equal(deriveBookTitle({ title: '' }, online), 'Guide');
});

test('enrolling a PDF never saves the browser address as its book title', () => {
  const url='https://example.org:8443/papers/%E5%8E%9F%E7%90%86_2026.PDF?signature=private#page=7';
  for (const title of [url, url.slice(8), 'example.org:8443/papers/原理_2026.PDF', '原理_2026.PDF?signature=private']) {
    assert.equal(deriveBookTitle({title},url),'原理 2026');
  }
  assert.equal(deriveBookTitle({title:local},local),'My Book');
  assert.equal(deriveBookTitle({title:'download?token=private'},'https://example.org/download?token=private'),'download');
  assert.equal(deriveBookTitle({title:' HTTP/3 与 PDF '},url),'HTTP/3 与 PDF');
});


test('explicitly added suffixless online PDFs can still be tracked on revisit', () => {
  const url = 'https://example.org/download?id=42#page=3';
  const book = enrollBook([], {
    url, title: 'Download endpoint', allowSuffixlessOnline: true
  }, 1000, 'reading').book;
  const next = touchTrackedBook([book], 'https://example.org/download?id=42', 33000);
  assert.equal(next[0].openCount, undefined);
  assert.equal(next[0].lastOpenedAt,33000);
  assert.equal(addReadingSeconds(next, url, 30)[0].readSeconds, 30);
});

test('web bookmarks preserve query and fragment, title and kind; track only exact saved page', async () => {
  const { describeRecordUrl, findTrackedRecord, recordKind } = await import('../src/core.mjs');
  const url = 'https://example.org/docs?q=1#/guide';
  const input = describeRecordUrl(url);
  assert.deepEqual(input, { url, kind: 'web' });
  const { books, book } = enrollBook([], { ...input, title: 'Guide' }, 1000, 'reading');
  assert.equal(book.kind, 'web');
  assert.equal(book.type, 'online');
  assert.equal(book.url, url);
  assert.equal(findTrackedRecord(books, url).id, book.id);
  assert.equal(enrollBook(books, input, 2000, 'reading').added, false);
  assert.equal(findTrackedRecord(books, 'https://example.org/docs?q=1#/other'), undefined);
  assert.equal(touchTrackedBook(books, url, 40000)[0].lastOpenedAt, 40000);
  assert.equal(book.openCount,undefined);
  assert.equal(addReadingSeconds(books, url, 20)[0].readSeconds, 20);
  assert.strictEqual(addReadingSeconds(books, 'https://example.org/docs?q=1#/other', 20), books);
  assert.equal(recordKind({url: 'https://example.org/download?id=1'}), 'pdf');
  assert.equal(describeRecordUrl('https://example.org/book.pdf#page=2').kind, 'pdf');
  assert.equal(describeRecordUrl('https://example.org/download?id=1', 'pdf').kind, 'pdf');
  assert.equal(describeRecordUrl('file:///tmp/page.html'), null);
  for (const bad of ['javascript:alert(1)', 'edge://settings', 'https://u:p@example.org/']) {
    assert.equal(describeRecordUrl(bad), null);
  }
});

test('reading time tracks an explicitly opened pathless cloud PDF by record ID',()=>{
  const books=[{id:'a',tracked:true,url:'',readSeconds:0},{id:'b',tracked:true,url:'',readSeconds:0}];
  const next=addReadingSeconds(books,null,30,{bookId:'b'});
  assert.equal(next[0],books[0]);
  assert.equal(next[1].readSeconds,30);
  assert.equal(addReadingSeconds(books,null,30,{bookId:'missing'}),books);
});
