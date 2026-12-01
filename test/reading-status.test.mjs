import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { getReadingStatus, updateReadingStatus, filterReadingRecords, readingStatusCounts } from '../src/reading-status.mjs';
import { renderReadingViews, createReadingStatusMenu, installReadingMenuDismiss, createMenuSafeRender } from '../src/reading-status-ui.mjs';
import { createBackup, mergeBackup, inspectBackup } from '../src/backup.mjs';
import { addReadingSeconds, touchTrackedBook } from '../src/core.mjs';

const record = (fields = {}) => ({id:'one',kind:'web',type:'online',url:'https://example.org/article',title:'RDMA article',tracked:true,shelfId:'notes',readSeconds:0,openCount:1,firstOpenedAt:1,lastOpenedAt:1,...fields});
test('legacy records derive status from five minutes, never auto-finish', () => {
  assert.equal(getReadingStatus(record()), 'unread');
  assert.equal(getReadingStatus(record({readSeconds:299})), 'unread');
  assert.equal(getReadingStatus(record({readSeconds:300})), 'reading');
  assert.equal(getReadingStatus(record({readSeconds:99999})), 'reading');
});
test('manual status wins over reading time and reopening; timestamps and history survive', () => {
  let books = [record({readSeconds:500}), record({id:'other'})];
  books = updateReadingStatus(books,'one','finished',1234);
  assert.equal(books[0].finishedAt,1234);
  assert.equal(updateReadingStatus(books,'one','finished',2345),books);
  books = touchTrackedBook(books,books[0].url,30000);
  books = addReadingSeconds(books,books[0].url,60);
  assert.equal(getReadingStatus(books[0]),'finished');
  assert.equal(books[0].readSeconds,560);
  books = updateReadingStatus(books,'one','unread',2345);
  assert.equal(getReadingStatus(books[0]),'unread');
  assert.equal(books[0].finishedAt,undefined);
  assert.equal(books[0].shelfId,'notes');
  assert.equal(books[0].readSeconds,560);
  assert.throws(()=>updateReadingStatus(books,'one','invalid',1));
  assert.throws(()=>updateReadingStatus(books,'missing','reading',1));
});
test('views intersect category, source and search and do not duplicate records', () => {
  const books = [record(),record({id:'two',title:'RDMA PDF',kind:'pdf',readSeconds:300}),record({id:'three',shelfId:'other',readingStatus:'reading'}),record({id:'four',readingStatus:'finished'}),record({id:'untracked',tracked:false})];
  assert.deepEqual(readingStatusCounts(books),{all:4,unread:1,reading:2,finished:1});
  assert.deepEqual(filterReadingRecords(books,{readingView:'reading',category:'notes',source:'online',search:'rdma'}).map(b=>b.id),['two']);
  assert.deepEqual(filterReadingRecords(books,{readingView:'unread',source:'web'}).map(b=>b.id),['one']);
});
test('view buttons and status menu are accessible, selectable and do not modify records locally', async () => {
  const doc = new JSDOM('<div id="views"></div>').window.document;
  const books = [record(),record({id:'two',readSeconds:300})];
  let selected, action;
  renderReadingViews(doc.querySelector('#views'),books,'all',v=>selected=v);
  const button = doc.querySelector('[data-reading-view="reading"]');
  assert.equal(button.textContent,'阅读中 · 1');
  button.click(); assert.equal(selected,'reading');
  const menu = createReadingStatusMenu(doc,books[0],{onStatus:async status=>{action=status;}});
  doc.body.append(menu);
  menu.querySelector('summary').click();
  assert.equal(menu.open,true);
  menu.querySelector('[data-reading-status="finished"]').click();
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(action,'finished');
  assert.equal(menu.open,false);
  assert.equal(books[0].readingStatus,undefined);
});
test('backup preserves manual state, accepts old backups and keeps local explicit state on merge', () => {
  const shelves=[{id:'notes',name:'资料'}];
  const data={books:[record({readingStatus:'finished',finishedAt:123})],shelves};
  const backup=createBackup(data);
  assert.equal(backup.schemaVersion,4);
  assert.equal(backup.records[0].finishedAt,123);
  assert.equal(mergeBackup({books:[],shelves},backup).books[0].readingStatus,'finished');
  assert.equal(mergeBackup({books:[record()],shelves},backup).books[0].readingStatus,'finished');
  assert.equal(mergeBackup({books:[record({readingStatus:'unread'})],shelves},backup).books[0].readingStatus,'unread');
  const old=createBackup({books:[record({readSeconds:400})],shelves});
  old.schemaVersion=2;
  assert.equal(getReadingStatus(mergeBackup({books:[],shelves},old).books[0]),'reading');
  assert.throws(()=>inspectBackup({...backup,records:[{...backup.records[0],readingStatus:'bad'}]}));
  assert.throws(()=>inspectBackup({...backup,records:[{...backup.records[0],readingStatus:'reading'}]}));
});


test('scroll and background refresh do not dismiss the open action menu', async () => {
  const doc = new JSDOM('<div id="records"></div>').window.document;
  const root = doc.querySelector('#records');
  installReadingMenuDismiss(doc);
  let renders = 0;
  const render = createMenuSafeRender(doc, () => { renders++; root.replaceChildren(); });
  const menu = createReadingStatusMenu(doc,record(),{onStatus:async()=>{}});
  root.append(menu);
  menu.querySelector('summary').click();
  assert.equal(menu.open,true);
  doc.dispatchEvent(new doc.defaultView.Event('scroll'));
  assert.equal(menu.open,true);
  render(); render();
  assert.equal(renders,0);
  assert.equal(menu.isConnected,true);
  menu.open = false;
  await new Promise(resolve=>setTimeout(resolve,20));
  assert.equal(renders,1);
});

test('local PDF stays in the local filter regardless of cloud storage state or device path',()=>{
  for(const url of ['file:///a.pdf','']){
    const book=record({kind:'pdf',type:'local',url,cloudLocalId:crypto.randomUUID()});
    for(const status of ['stored','uploading','missing','error']){
      const pdfStorageStatuses={[book.id]:{status,title:book.title}};
      assert.deepEqual(filterReadingRecords([book],{source:'local',pdfStorageStatuses}),[book]);
      assert.deepEqual(filterReadingRecords([book],{source:'online',pdfStorageStatuses}),[]);
    }
  }
});
