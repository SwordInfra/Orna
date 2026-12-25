import {startDomainController} from './worker-controller-fixture.mjs';
import {fixtureStorage} from './record-storage-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {directReaderUrl} from '../src/reader/route.mjs';

function event() {
  const listeners = [];
  return {
    addListener(fn) { listeners.push(fn); },
    emit(...args) { for (const fn of listeners) fn(...args); },
    listeners
  };
}

test('visiting PDF does not enroll; user click enrolls; removal never auto-reenrolls', async () => {
  const local = { books: [], shelves: [{ id: 'reading', name: 'Reading' }] };
  const session = {};
  const storageWrites = [];
  const openedTabs = [];
  const focusedTabs = [], focusedWindows = [];
  let visibleTabs,liveReader;
  const renderedCovers = [];
  let offscreenOpened = false;
  let onlinePermission = false;
  let coverFailure = null;
  let coverPageCount;
  let pendingCover;
  let initialOffscreenListenerMiss = true;
  const currentTab = { id: 101, status:'complete', title: 'Example Book', url: 'file:///Users/test/book.pdf' };
  const get = data => async keys => {
    const names = typeof keys === 'string' ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys || {});
    return Object.fromEntries(names.filter(k => k in data).map(k => [k, data[k]]));
  };
  globalThis.chrome = {
    storage: {
      local: fixtureStorage(local,{onWrite:keys=>storageWrites.push(keys)}),
      session: { get: get(session), set: async patch => Object.assign(session, patch) }
    },
    alarms: { onAlarm: event(), create: async () => {} },
    mimeHandler:{getMimeHandlerOptions:async type=>({enabled:type==='application/pdf'})},
    tabs: {
      onUpdated: event(), onActivated: event(), onRemoved: event(),
      create: async details => openedTabs.push(details),
      get: async id => { const tab=(visibleTabs||[currentTab]).find(t=>t.id===id);if(!tab)throw Error('No tab');return tab; },
      query: async () => visibleTabs||[currentTab],
      update: async(id,change)=>{focusedTabs.push([id,change]);return {...visibleTabs.find(t=>t.id===id),...change};}
    },
    runtime: {
      onMessage: event(), onInstalled: event(),
      getURL: path => "chrome-extension://test/"+path,
      sendMessage: async message => {
        if(message.namespace==='orna-reader'){
          if(message.type==='mime-enrolled')return {accepted:message.tabId===currentTab.id};
          if(['mime-binding','reading-sample'].includes(message.type))return liveReader?.tabId===message.tabId?liveReader:null;
        }
        if (message.namespace === 'weblibrary-offscreen' && message.type === 'render-cover') {
          if (initialOffscreenListenerMiss) {
            initialOffscreenListenerMiss = false;
            throw new Error('Could not establish connection. Receiving end does not exist.');
          }
          renderedCovers.push(message.book);
          if(pendingCover){
            chrome.runtime.onMessage.emit({namespace:'orna-cover-progress',jobId:message.jobId,pageCount:213},
              {id:chrome.runtime.id,url:chrome.runtime.getURL('src/offscreen.html')});
            await pendingCover;
            return {ok:true,pageCount:213};
          }
          return coverFailure ? { ok: false, error: coverFailure, pageCount:coverPageCount } : { ok: true, pageCount:coverPageCount, rich: message.book.kind === 'web' };
        }
        throw new Error('Unexpected extension runtime message');
      }
    },
    permissions: {
      onAdded: event(),
      contains: async () => onlinePermission
    },
    extension: { isAllowedFileSchemeAccess: async () => true },
    offscreen: {
      hasDocument: async () => offscreenOpened,
      createDocument: async details => {
        assert.equal(details.url, 'src/offscreen.html');
        assert.ok(details.reasons.includes('BLOBS'));
        offscreenOpened = true;
      }
    },
    windows: { getLastFocused: async () => ({ focused: true, id: 1 }), get:async id=>({id,state:'normal'}), update:async(id,change)=>focusedWindows.push([id,change]) },
    idle: { queryState: async () => 'active' }
  };

  const controller=startDomainController();
  const pause = () => new Promise(resolve => setTimeout(resolve, 15));
  const waitForCoverState = async (id, state) => {
    for (let i = 0; i < 40; i++) {
      await pause();
      if (local.coverStatuses?.[id]?.state === state) return;
    }
    assert.fail('Expected offscreen cover state: ' + state);
  };
  const waitForCover = id => waitForCoverState(id, 'ready');
  await pause();
  assert.deepEqual(local.books, [], 'legacy, silently auto-collected books must be removed');
  assert.equal(local.shelves[0].name, '未分类', 'old default Reading is renamed to Uncategorized');

  chrome.tabs.onUpdated.emit(101, { status: 'complete' }, currentTab);
  await pause();
  assert.equal(local.books.length, 0, 'visiting a PDF cannot create books');

  async function action(type, fields = {}, sender={}) {
    return new Promise(resolve => {
      chrome.runtime.onMessage.emit({ namespace: 'weblibrary', type, ...fields }, sender, resolve);
    });
  }
  const readerBase=chrome.runtime.getURL('src/reader/reader.html');
  const streamState=tab=>action('reader-state',{sourceUrl:tab.url},{url:readerBase,frameId:5,tab});
  assert.equal((await streamState(currentTab)).tracked,false);
  assert.equal(local.books.length,0,'an active MIME viewer does not enroll an untracked document');
  const beforeWelcome=structuredClone(local);
  chrome.runtime.onInstalled.emit({reason:'install'});
  chrome.runtime.onInstalled.emit({reason:'install'});
  chrome.runtime.onInstalled.emit({reason:'update'});
  chrome.runtime.onInstalled.emit({reason:'chrome_update'});
  await pause();
  assert.deepEqual(openedTabs,[{url:'chrome-extension://test/src/welcome.html'}]);
  assert.deepEqual(local,{...beforeWelcome,welcomeIntroduced:true,welcomeAuthorizationPending:true});
  let response = await action('enroll-current', { tabId: 101, shelfId: 'reading' });
  assert.equal(response.ok, true);
  assert.equal(response.added, true);
  assert.equal(response.readerOpened,true);
  assert.equal((await streamState(currentTab)).recordId,response.book.id);
  assert.deepEqual(focusedTabs,[],'enrollment binds the open PDF without a new navigation');
  assert.equal(local.books.length, 1);
  assert.equal(local.books[0].type, 'local');
  assert.equal(local.books[0].tracked, true);
  await waitForCover(local.books[0].id);
  assert.equal(renderedCovers.length, 1, 'an enrolled local PDF is rendered automatically');
  assert.equal(offscreenOpened, true);

  response = await action('enroll-current', { tabId: 101, shelfId: 'reading' });
  assert.equal(response.added, false);
  assert.equal(local.books.length, 1, 'repeated add must not duplicate');

  const bookId = local.books[0].id;
  const originalRecord={...local.books[0]};
  assert.deepEqual(Object.keys(originalRecord.libraryFieldTimes).sort(),['category_id','reading_status','title']);
  assert.equal((await action('rename-record',{bookId,title:'   新 PDF 标题   '})).ok,true);
  const renamedAt=local.books[0].libraryFieldTimes.title;
  assert.ok(Number.isSafeInteger(renamedAt)&&renamedAt>=originalRecord.libraryFieldTimes.title);
  assert.deepEqual(local.books[0],{...originalRecord,title:'新 PDF 标题',libraryFieldTimes:{...originalRecord.libraryFieldTimes,title:renamedAt}});
  assert.equal((await action('rename-record',{bookId,title:'  '})).ok,false);
  assert.equal((await action('rename-record',{bookId:'missing',title:'X'})).ok,false);
  assert.equal((await action('enroll-current',{tabId:101,expectedUrl:'file:///wrong.pdf',shelfId:'reading'})).ok,false);
  assert.equal((await action('enroll-current',{tabId:101,shelfId:'reading'})).book.title,'新 PDF 标题');
  assert.equal(local.books[0].title,'新 PDF 标题');

  currentTab.url = 'https://host.test/download.pdf?id=123';
  response = await action('enroll-online', { url: currentTab.url, title: 'Web PDF' });
  assert.equal(response.ok, true);
  assert.equal(local.books.length, 2);
  assert.equal(local.books[1].type, 'online');
  await pause();
  assert.equal(local.coverStatuses[local.books[1].id].state, 'permission-required');
  onlinePermission = true;
  chrome.permissions.onAdded.emit({ origins: ['https://host.test/*'] });
  await waitForCover(local.books[1].id);
  assert.equal(renderedCovers.length, 2, 'permission grant causes queued online cover rendering');
  chrome.tabs.onActivated.emit({ tabId: 101 });
  await pause();
  assert.equal(local.books.length, 2);

  response = await action('create-category', { name: '工作资料' });
  assert.equal(response.ok, true);
  assert.equal(response.category.name, '工作资料');
  const newId = response.category.id;
  response = await action('move-book', { bookId, shelfId: newId });
  assert.equal(response.ok, true);
  assert.equal(local.books[0].shelfId, newId);
  assert.equal(local.books[0].libraryFieldTimes.title,renamedAt);
  assert.ok(Number.isSafeInteger(local.books[0].libraryFieldTimes.category_id));
  const beforeCategoryChange=structuredClone(local.books[0]);
  assert.equal((await action('rename-category',{shelfId:newId,name:'  技术文档  '})).ok,true);
  assert.equal(local.shelves.find(c=>c.id===newId).name,'技术文档');
  assert.ok(Number.isSafeInteger(local.shelves.find(c=>c.id===newId).libraryFieldTimes.name));
  assert.deepEqual(local.books[0],beforeCategoryChange);
  assert.equal((await action('rename-category',{shelfId:'reading',name:'X'})).ok,false);
  assert.equal((await action('delete-category',{shelfId:'reading'})).ok,false);
  assert.equal((await action('delete-category',{shelfId:newId})).ok,true);
  assert.ok(storageWrites.at(-1).includes('shelves')&&storageWrites.at(-1).some(k=>k.startsWith('book:')));
  assert.equal(local.shelves.some(c=>c.id===newId),false);
  const movedAt=local.books[0].libraryFieldTimes.category_id;
  assert.ok(movedAt>=beforeCategoryChange.libraryFieldTimes.category_id);
  assert.deepEqual(local.books[0],{...beforeCategoryChange,shelfId:'reading',libraryFieldTimes:{...beforeCategoryChange.libraryFieldTimes,category_id:movedAt}});
  assert.equal((await action('move-book',{bookId,shelfId:newId})).ok,false);

  response = await action('remove-book', { bookId });
  assert.equal(response.ok, true);
  assert.equal(local.books.length, 1);
  currentTab.url = 'file:///Users/test/book.pdf';
  chrome.tabs.onUpdated.emit(101, { status: 'complete' }, currentTab);
  await pause();
  assert.equal(local.books.length, 1, 'reopening removed PDF must not re-add it');

  // The background timer must ignore unregistered PDFs, too.
  local.books=local.books.map(book=>({...book,readingStatus:'unread'})); // Simulate catalog hydration.
  const oldTime = Date.now;
  let clock = 90000;
  Date.now = () => clock;
  try {
    currentTab.url = 'https://host.test/download.pdf?id=123';
    const state=await streamState(currentTab);
    assert.equal(state.recordId,local.books[0].id);
    liveReader={tabId:currentTab.id,accessId:controller.accessId,recordId:state.recordId,createdAt:state.createdAt,period:'painted'};
    chrome.alarms.onAlarm.emit({ name: 'reading-tick' });
    await pause();
    clock += 30000;
    chrome.alarms.onAlarm.emit({ name: 'reading-tick' });
    await pause();
    assert.equal(local.books[0].readSeconds, 30, 'only explicitly enrolled PDF accrues time');
    assert.equal(local.books[0].readingStatus,'reading','a synced unread record automatically transitions after thirty seconds');
    assert.equal(local['readingSummary:ALL'],undefined,'guest never collects global activity');
    assert.equal(local.readingActivitySyncV1,undefined);
    assert.equal(local.books[0].readingPeriods,undefined);
    currentTab.url = 'https://host.test/untracked.pdf';
    clock += 30000;
    chrome.alarms.onAlarm.emit({ name: 'reading-tick' });
    await pause();
    clock += 30000;
    chrome.alarms.onAlarm.emit({ name: 'reading-tick' });
    await pause();
    assert.equal(local.books[0].readSeconds, 30, 'untracked PDF must not accrue time');
    assert.equal(local['readingSummary:ALL'],undefined,'guest never collects global activity');
  } finally {
    liveReader=undefined;
    Date.now = oldTime;
  }

  currentTab.url = 'https://host.test/untracked.pdf';
  chrome.tabs.onUpdated.emit(101, { status: 'complete' }, currentTab);
  await pause();
  assert.equal(local.books.length, 1, 'untracked online PDF must not be recorded');

  // Creating a category while adding an untracked PDF must persist both
  // changes in one operation, and the record must belong to that category.
  currentTab.url = 'file:///Users/test/second-book.pdf';
  response = await action('create-category-and-enroll', { name: '工程文档', tabId: 101 });
  assert.equal(response.ok, true, response.error);
  assert.equal(response.added, true);
  assert.equal(local.books.find(b => b.url === currentTab.url)?.shelfId, response.category.id);
  assert.equal(local.shelves.find(c => c.id === response.category.id)?.name, '工程文档');
  assert.ok(storageWrites.at(-1).includes('shelves')&&storageWrites.at(-1).some(k=>k.startsWith('book:')),
    'category and record must be committed in a single storage operation');

  response = await action('create-category-and-enroll', {
    name: '论文', url: 'https://host.test/paper.pdf'
  });
  assert.equal(response.ok, true, response.error);
  assert.equal(local.books.find(b => b.url === 'https://host.test/paper.pdf')?.shelfId, response.category.id);

  const beforeCount = local.shelves.length;
  response = await action('create-category-and-enroll', { name: '非法', tabId: 101, url: 'chrome://settings' });
  assert.equal(response.ok, false);
  assert.equal(local.shelves.length, beforeCount, 'failed enroll must not leave an empty new category');

  // Existing record: create category and move the record, no duplicate.
  const enrolledCount = local.books.length;
  response = await action('create-category-and-enroll', { name: '收藏资料', tabId: 101 });
  assert.equal(response.ok, true, response.error);
  assert.equal(response.added, false);
  assert.equal(local.books.length, enrolledCount);
  assert.equal(local.books.find(b => b.url === currentTab.url)?.shelfId, response.category.id);

  // A valid category name with an invalid tab must not create an orphan.
  const preErrorCategories = local.shelves.length;
  currentTab.url = 'chrome://settings';
  response = await action('create-category-and-enroll', { name: '错误类别', tabId: 101 });
  assert.equal(response.ok, false);
  assert.equal(local.shelves.length, preErrorCategories);

  // Page metadata is available while the thumbnail is still rendering.
  for(const book of local.books)await waitForCover(book.id);
  let finishCover;
  pendingCover=new Promise(resolve=>{finishCover=resolve;});
  currentTab.url='file:///Users/test/metadata-first.pdf';
  const early=(await action('enroll-current',{tabId:101})).book;
  try {
    for(let i=0;i<40&&!local.books.find(b=>b.id===early.id)?.pdfMetadata;i++)await pause();
    assert.equal(local.books.find(b=>b.id===early.id)?.pdfMetadata?.pageCount,213);
    assert.equal(local.coverStatuses[early.id].state,'rendering');
    assert.equal(local.books.find(b=>b.id===early.id).progress,undefined);
  } finally {finishCover();pendingCover=null;}
  await waitForCover(early.id);

  // A failed background render is reported and can be explicitly retried.
  coverFailure = '测试：PDF 下载被拒绝';
  coverPageCount=1000;
  currentTab.url = 'file:///Users/test/retry-cover.pdf';
  response = await action('enroll-current', { tabId: 101, shelfId: 'reading' });
  assert.equal(response.ok, true);
  await waitForCoverState(response.book.id, 'error');
  assert.match(local.coverStatuses[response.book.id].error, /下载被拒绝/);
  assert.equal(local.books.find(b=>b.id===response.book.id).pdfMetadata.pageCount,1000,'total survives cover failure without Cloud Sync');
  coverPageCount=undefined;
  coverFailure = null;
  const retry = await action('generate-cover', { bookId: response.book.id });
  assert.equal(retry.ok, true);
  await waitForCoverState(response.book.id, 'ready');
  assert.equal(local.coverStatuses[response.book.id].error, undefined);
  assert.equal(local.books.find(b=>b.id===response.book.id).pdfMetadata.pageCount,1000);

  // Reconcile stale status from a previous renderer or an interrupted worker.
  const recoveredId = response.book.id;
  for (const status of [{state:'rendering'}, {state:'error', error:'old renderer'}, {state:'ready'}]) {
    local.coverStatuses[recoveredId] = status;
    const before = renderedCovers.length;
    assert.equal((await action('recover-cover', {bookId: recoveredId})).ok, true);
    for (let i = 0; i < 40 && renderedCovers.length === before; i++) await pause();
    await waitForCover(recoveredId);
    assert.equal(renderedCovers.length, before + 1, 'missing cover must be recovered');
  }
  // A visible legacy cached cover requests only its missing page metadata.
  // A complete record must not enter the renderer again for that request.
  let beforeMetadata=renderedCovers.length;
  assert.equal((await action('recover-cover',{bookId:recoveredId,missing:false})).queued,false);
  await pause();
  assert.equal(renderedCovers.length,beforeMetadata);
  // A different legacy record with a cached cover but no total gets one recovery.
  const legacyBook=local.books.find(b=>b.id!==recoveredId&&b.kind!=='web'&&b.type==='local'&&!b.pdfMetadata);
  assert.ok(legacyBook);
  local.coverStatuses[legacyBook.id]={state:'ready',rendererVersion:2};
  coverPageCount=123;
  await controller.scheduleCover(legacyBook); // Same non-forced path used by startup recovery.
  for(let i=0;i<40&&renderedCovers.length===beforeMetadata;i++)await pause();
  await waitForCover(legacyBook.id);
  assert.equal(local.books.find(b=>b.id===legacyBook.id).pdfMetadata.pageCount,123);
  assert.equal((await action('recover-cover',{bookId:legacyBook.id,missing:false})).queued,false);
  coverPageCount=undefined;
  coverFailure = 'new error';
  await action('generate-cover', {bookId: recoveredId});
  await waitForCoverState(recoveredId, 'error');
  const beforeNoRetry = renderedCovers.length;
  assert.equal((await action('recover-cover', {bookId: recoveredId})).ok, true);
  await pause();
  assert.equal(renderedCovers.length, beforeNoRetry, 'new render failures must not retry endlessly');
  coverFailure = null;
  await action('generate-cover', {bookId: recoveredId});
  await waitForCover(recoveredId);

  // Ordinary webpages remain opt-in; permission gates rich covers.
  const renderCount = renderedCovers.length;
  currentTab.url = 'https://example.org/docs?q=1#/intro';
  currentTab.title = 'Documentation';
  const beforeWeb = local.books.length;
  chrome.tabs.onUpdated.emit(101, {status: 'complete'}, currentTab);
  await pause();
  assert.equal(local.books.length, beforeWeb);
  onlinePermission = false;
  response = await action('create-category-and-enroll', {name: '网页资料', tabId: 101});
  assert.equal(response.ok, true, response.error);
  assert.equal(response.book.kind, 'web');
  assert.equal(response.book.title, 'Documentation');
  assert.equal(response.book.url, currentTab.url);
  assert.equal(response.book.shelfId, response.category.id);
  const webId = response.book.id;
  const duplicate = await action('enroll-link', {url: currentTab.url});
  assert.equal(duplicate.added, false);
  assert.equal(duplicate.book.id, webId);
  await pause();
  assert.equal(renderedCovers.length, renderCount);
  assert.equal(local.coverStatuses[webId].state, 'permission-required');
  onlinePermission = true;
  chrome.permissions.onAdded.emit({origins:['https://example.org/*']});
  await waitForCover(webId);
  assert.equal(renderedCovers.filter(b => b.id === webId).length, 1);
  assert.equal((await action('generate-cover', {bookId: webId})).ok, true);
  await waitForCover(webId);

  // Manual status changes are serialized and preserve reading history/category.
  const originalWeb = local.books.find(b => b.id === webId);
  assert.equal((await action('set-reading-status', {bookId:webId,status:'finished'})).ok,true);
  const finished = local.books.find(b => b.id === webId);
  assert.equal(finished.readingStatus,'finished');
  assert.ok(Number.isSafeInteger(finished.finishedAt));
  assert.equal(finished.shelfId,originalWeb.shelfId);
  assert.ok(Number.isSafeInteger(finished.libraryFieldTimes.reading_status));
  assert.equal(finished.libraryFieldTimes.title,originalWeb.libraryFieldTimes.title);
  assert.equal((await action('set-reading-status', {bookId:webId,status:'bogus'})).ok,false);
  assert.equal((await action('set-reading-status', {bookId:'missing',status:'reading'})).ok,false);
  assert.equal(local.books.find(b => b.id === webId).readingStatus,'finished');

  const webClock = Date.now;
  let now = 300000;
  Date.now = () => now;
  try {
    chrome.alarms.onAlarm.emit({name: 'reading-tick'});
    await pause();
    now += 30000;
    chrome.alarms.onAlarm.emit({name: 'reading-tick'});
    await pause();
    assert.equal(local.books.find(b => b.id === webId).readSeconds, 30);
    assert.equal(local.books.find(b => b.id === webId).readingStatus, 'finished');
    currentTab.url = 'https://example.org/docs?q=1#/other';
    now += 30000;
    chrome.alarms.onAlarm.emit({name: 'reading-tick'});
    await pause();
    assert.equal(local.books.find(b => b.id === webId).readSeconds, 30);
    assert.equal(local.books.find(b => b.id === webId).readingStatus, 'finished');
  } finally { Date.now = webClock; }
  response = await action('enroll-link', {url: 'https://example.org/other-page'});
  assert.equal(response.book.kind, 'web');
  response = await action('remove-book', {bookId: response.book.id});
  assert.equal(response.ok, true);
  currentTab.url = 'https://example.org/other-page';
  chrome.tabs.onUpdated.emit(101, {status: 'complete'}, currentTab);
  await pause();
  assert.ok(!local.books.some(b => b.url === currentTab.url));

  // All new enrollment routes classify from the URL, not caller-supplied kind.
  onlinePermission=false;
  for (const [type,fields,kind] of [
    ['enroll-link',{url:'https://example.org/auto-download?name=a.pdf',kind:'pdf'},'web'],
    ['enroll-link',{url:'https://example.org/auto.PDF?token=1#page=2',kind:'web'},'pdf'],
    ['create-category-and-enroll',{url:'https://example.org/auto-category',kind:'pdf',name:'Auto category'},'web']
  ]) {
    const saved=await action(type,fields);
    assert.equal(saved.ok,true,saved.error);
    assert.equal(saved.book.kind,kind);
    await action('remove-book',{bookId:saved.book.id});
  }
  currentTab.url='https://example.org/auto-tab';
  const autoTab=await action('enroll-current',{tabId:101,kind:'pdf'});
  assert.equal(autoTab.book.kind,'web');
  await action('remove-book',{bookId:autoTab.book.id});
  const localLink=await action('enroll-link',{url:'file:///tmp/browse.pdf'});
  assert.equal(localLink.ok,true,localLink.error);
  assert.equal(localLink.book.type,'local');
  assert.equal(localLink.book.kind,'pdf');
  await action('remove-book',{bookId:localLink.book.id});
  const localCategory=await action('create-category-and-enroll',{url:'file:///tmp/browse2.pdf',name:'Local PDF category'});
  assert.equal(localCategory.ok,true,localCategory.error);
  assert.equal(localCategory.book.shelfId,localCategory.category.id);
  assert.equal(localCategory.book.type,'local');
  await action('remove-book',{bookId:localCategory.book.id});
  assert.equal((await action('enroll-link',{url:'file:///tmp/invalid.txt'})).ok,false);
  const originalFileAccess=chrome.extension.isAllowedFileSchemeAccess;
  chrome.extension.isAllowedFileSchemeAccess=async()=>false;
  assert.equal((await action('enroll-link',{url:'file:///tmp/denied.pdf'})).ok,false);
  assert.equal((await action('create-category-and-enroll',{url:'file:///tmp/denied.pdf',name:'Denied category'})).ok,false);
  assert.equal(local.shelves.some(s=>s.name==='Denied category'),false);
  chrome.extension.isAllowedFileSchemeAccess=originalFileAccess;
  const invalidLegacy=await action('enroll-online',{url:'https://example.org/not-a-pdf'});
  assert.equal(invalidLegacy.ok,false);
  onlinePermission=true;

  // Obsolete commands fail closed without changing the saved library.
  assert.equal((await action('set-reading-status',{bookId:webId,status:'reading'})).ok,true);
  assert.equal(local.books.find(b=>b.id===webId).finishedAt,undefined);
  const prior=structuredClone({books:local.books,shelves:local.shelves});
  assert.equal((await action('export-backup')).ok,false);
  assert.equal((await action('import-backup',{backup:{records:[]}})).ok,false);
  assert.deepEqual({books:local.books,shelves:local.shelves},prior);
  // Upgrades may leave an old Edge profile hint. Reader navigation, tab
  // closure, and refresh must not inspect the profile or replace cloud state.
  const originalFetch=globalThis.fetch,requests=[];
  const navigatorDescriptor=Object.getOwnPropertyDescriptor(globalThis,'navigator');
  local.nativeProgressDb='file:///tmp/Profile/Pdf/pdfSQLite';
  chrome.runtime.getPlatformInfo=async()=>({os:'linux'});
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{userAgent:'Edg/158.0'}});
  try{
    globalThis.fetch=async url=>{requests.push(url);throw Error('Unexpected profile access');};
    const enrolled=await action('enroll-link',{url:'file:///home/dj/wl-edge-probe.FneK6K/progress-test.pdf'});
    const {id,url}=enrolled.book;
    await waitForCover(id);
    assert.equal((await action('refresh-native-progress')).ok,true);
    const stored=local.books.find(b=>b.id===id);
    assert.equal(stored.progress,undefined);
    const restored={...stored,progress:{version:2,page:12,updatedAt:Date.now()},nativeProgressRestore:'pending',nativeProgressRestoreSource:'cloud'};
    await chrome.storage.local.set({['book:'+id]:restored});
    const beforeOpenCount=openedTabs.length;
    // The URL alone is insufficient to reuse a native or different-account tab.
    const tab={id:202,windowId:6,url:url+'#page=3',lastAccessed:100};
    visibleTabs=[tab];
    assert.equal((await action('open-record',{bookId:id})).ok,true);
    assert.equal(openedTabs.length,beforeOpenCount+1);
    assert.deepEqual(openedTabs.at(-1),{url});
    assert.equal((await streamState(tab)).page,12);
    liveReader={tabId:tab.id,accessId:controller.accessId,recordId:id,createdAt:stored.firstOpenedAt};
    const reused=await action('open-record',{bookId:id});
    assert.equal(reused.timings.reusedTab,true);
    assert.equal(openedTabs.length,beforeOpenCount+1);
    assert.deepEqual(focusedTabs.at(-1),[202,{active:true}]);
    assert.deepEqual(focusedWindows.at(-1),[6,{focused:true}]);
    chrome.tabs.onRemoved.emit(tab.id,{windowId:6,isWindowClosing:false});
    visibleTabs=[];
    liveReader=undefined;
    assert.equal((await action('refresh-native-progress')).ok,true);
    assert.equal(local.books.find(b=>b.id===id).progress.page,12);
    assert.equal((await action('relink-local-pdf',{bookId:id,path:'/tmp/same-book.pdf'})).ok,false);
    assert.equal((await action('set-native-progress-db',{path:''})).ok,false);

    // Without a MIME implementation the same shelf item opens a direct
    // session-bound Reader. The page comes from storage rather than the URL.
    delete chrome.mimeHandler;
    assert.equal((await action('open-record',{bookId:id})).ok,true);
    const direct=directReaderUrl(readerBase,id,controller.accessId);
    assert.deepEqual(openedTabs.at(-1),{url:direct});
    visibleTabs=[{...tab,id:203,url:direct}];
    const state=await action('reader-state',{},{url:direct,frameId:0,tab:visibleTabs[0]});
    assert.equal(state.ok,true,state.error);
    assert.equal(state.page,12);
    assert.equal(state.downloadUrl,url);
    assert.equal((await action('open-record',{bookId:id})).timings.reusedTab,true);
    assert.deepEqual(focusedTabs.at(-1),[203,{active:true}]);
    assert.deepEqual(requests,[],'no profile discovery or SQLite fetches');
    assert.equal(local.books.find(b=>b.id===id).progress.page,12);
  }finally{globalThis.fetch=originalFetch;Object.defineProperty(globalThis,'navigator',navigatorDescriptor);}
});
