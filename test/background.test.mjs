import {startDomainController} from './worker-controller-fixture.mjs';
import {fixtureStorage} from './record-storage-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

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
  let visibleTabs;
  const renderedCovers = [];
  let offscreenOpened = false;
  let onlinePermission = false;
  let coverFailure = null;
  let coverPageCount;
  let initialOffscreenListenerMiss = true;
  const currentTab = { id: 101, title: 'Example Book', url: 'file:///Users/test/book.pdf' };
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
        if (message.namespace === 'weblibrary-offscreen' && message.type === 'render-cover') {
          if (initialOffscreenListenerMiss) {
            initialOffscreenListenerMiss = false;
            throw new Error('Could not establish connection. Receiving end does not exist.');
          }
          renderedCovers.push(message.book);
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

  startDomainController();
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

  async function action(type, fields = {}) {
    return new Promise(resolve => {
      chrome.runtime.onMessage.emit({ namespace: 'weblibrary', type, ...fields }, {}, resolve);
    });
  }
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
  const renamedBackup=await action('export-backup');
  assert.equal(renamedBackup.backup.records[0].title,'新 PDF 标题');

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
  const oldTime = Date.now;
  let clock = 90000;
  Date.now = () => clock;
  try {
    currentTab.url = 'https://host.test/download.pdf?id=123';
    chrome.alarms.onAlarm.emit({ name: 'reading-tick' });
    await pause();
    clock += 30000;
    chrome.alarms.onAlarm.emit({ name: 'reading-tick' });
    await pause();
    assert.equal(local.books[0].readSeconds, 30, 'only explicitly enrolled PDF accrues time');
    currentTab.url = 'https://host.test/untracked.pdf';
    clock += 30000;
    chrome.alarms.onAlarm.emit({ name: 'reading-tick' });
    await pause();
    clock += 30000;
    chrome.alarms.onAlarm.emit({ name: 'reading-tick' });
    await pause();
    assert.equal(local.books[0].readSeconds, 30, 'untracked PDF must not accrue time');
  } finally {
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
  assert.equal((await action('recover-cover',{bookId:legacyBook.id,missing:false})).queued,true);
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

  // Backups are created from committed storage, and importing is a single
  // non-destructive write. Both are serialized behind normal mutations.
  const beforeBackupCount = local.books.length;
  assert.equal((await action('set-reading-status',{bookId:webId,status:'reading'})).ok,true);
  assert.equal(local.books.find(b => b.id === webId).finishedAt,undefined);
  const exported = await action('export-backup');
  assert.equal(exported.ok, true);
  assert.equal(exported.backup.format, 'weblibrary-records');
  assert.equal(exported.backup.records.length, beforeBackupCount);
  assert.equal(exported.backup.records.find(b=>b.id===webId).readingStatus,'reading');
  assert.ok(exported.backup.categories.some(cat => cat.name === '收藏资料'));

  const copy = structuredClone(exported.backup);
  copy.categories.push({ id: 'new-from-backup', name: 'Imported Category' });
  copy.records.push({
    id: 'import-record', url: 'https://example.org/imported.pdf',
    title: 'Imported Book', tracked: true, type: 'online',
    shelfId: 'new-from-backup', firstOpenedAt: 1, lastOpenedAt: 100,
    readSeconds: 999, openCount: 3
  });
  const restored = await action('import-backup', { backup: copy });
  assert.equal(restored.ok, true, restored.error);
  assert.equal(restored.addedRecords, 1);
  assert.equal(restored.addedCategories, 1);
  assert.ok(storageWrites.at(-1).includes('shelves')&&storageWrites.at(-1).some(k=>k.startsWith('book:')),
    'restore must write records and categories in one storage operation');
  assert.equal(local.books.length, beforeBackupCount + 1);
  assert.equal(local.books.find(b => b.id === 'import-record')?.readSeconds, 999);
  assert.equal(local.books.find(b => b.id === 'import-record')?.shelfId, 'new-from-backup');
  const repeated = await action('import-backup', { backup: copy });
  assert.equal(repeated.ok, true);
  assert.equal(repeated.addedRecords, 0);
  assert.equal(local.books.length, beforeBackupCount + 1);

  const beforeInvalid = JSON.stringify(local.books);
  const invalid = await action('import-backup', {
    backup: { ...copy, schemaVersion: 999 }
  });
  assert.equal(invalid.ok, false);
  assert.equal(JSON.stringify(local.books), beforeInvalid);
  // Read a fixture with the real Edge schema through the background API.
  // Import must retain page 12 even though this device's database has page 8.
  const fixture=await readFile(new URL('./fixtures/edge-progress.sqlite',import.meta.url));
  let sqliteReads=0;
  const originalFetch=globalThis.fetch;
  const navigatorDescriptor=Object.getOwnPropertyDescriptor(globalThis,'navigator');
  const profile='file:///tmp/Profile/';
  const ownId='a'.repeat(32);
  const journal=profile+'Local%20Extension%20Settings/'+ownId+'/';
  // Migrate the old configuration only as a hint; it cannot be used before
  // the current profile marker is verified.
  local.nativeProgressDb=profile+'Pdf/pdfSQLite';
  chrome.runtime.id=ownId;
  chrome.runtime.getPlatformInfo=async()=>({os:'linux'});
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{userAgent:'Edg/158.0'}});
  try{
    globalThis.fetch=async (url,options)=>{
      assert.equal(options.cache,'no-store');
      if(url===journal)return new Response('<script>addRow("000003.log","000003.log",0,100,"",0,"");</script>');
      if(url===journal+'000003.log')return new Response(local.nativeProgressProfileMarker);
      assert.equal(url,profile+'Pdf/pdfSQLite');
      assert.equal(session.nativeProgressDiscovery.db,url);
      sqliteReads++;return new Response(fixture);
    };
    const enrolled=await action('enroll-link',{url:'file:///home/dj/wl-edge-probe.FneK6K/progress-test.pdf'});
    const id=enrolled.book.id;
    assert.equal((await action('refresh-native-progress')).sampled,true);
    assert.equal(local.nativeProgressDb,profile+'Pdf/pdfSQLite');
    assert.equal(local.books.find(b=>b.id===id).progress.page,8);
    const exportWithPage=await action('export-backup');
    assert.equal(exportWithPage.backup.records.find(b=>b.id===id).progress.page,8);
    assert.ok(!JSON.stringify(exportWithPage.backup).includes('nativeProgress'));
    const newer=structuredClone(exportWithPage.backup);
    const progress=newer.records.find(b=>b.id===id).progress;
    progress.page=12;progress.updatedAt++;
    assert.equal((await action('import-backup',{backup:newer})).ok,true);
    assert.equal((await action('refresh-native-progress')).ok,true);
    assert.equal(local.books.find(b=>b.id===id).progress.page,12);
    const beforeOpenCount=openedTabs.length;
    visibleTabs=[{id:202,windowId:6,url:enrolled.book.url+'#page=3',lastAccessed:100}];
    assert.equal((await action('open-record',{bookId:id})).ok,true);
    assert.equal(openedTabs.length,beforeOpenCount);
    assert.deepEqual(focusedTabs.at(-1),[202,{active:true}]);
    assert.deepEqual(focusedWindows.at(-1),[6,{focused:true}]);
    // Reusing a live reader does not claim a new restore navigation.
    assert.equal(local.books.find(b=>b.id===id).nativeProgressRestore,'pending');
    visibleTabs=[];
    const now=Date.now,readsBeforeOpen=sqliteReads;
    // A completed capture remains usable after the old 2-second TTL.
    Date.now=()=>now()+10000;
    try{assert.equal((await action('open-record',{bookId:id})).ok,true);}
    finally{Date.now=now;}
    assert.equal(sqliteReads,readsBeforeOpen,'opening with a completed capture must not reread SQLite');
    assert.deepEqual(openedTabs.at(-1),{url:enrolled.book.url+'#page=12'});
    // A close invalidates the capture even if the queued background read
    // has not started yet. A foreground open must collect again.
    chrome.tabs.onRemoved.emit(202,{windowId:6,isWindowClosing:false});
    const readsAfterClose=sqliteReads;
    assert.equal((await action('open-record',{bookId:id})).ok,true);
    assert.ok(sqliteReads>readsAfterClose,'unsettled tab closure must be captured');
    assert.equal((await action('refresh-native-progress')).ok,true);
    assert.equal(local.books.find(b=>b.id===id).progress.page,12);
    assert.equal((await action('relink-local-pdf',{bookId:id,path:'/tmp/same-book.pdf'})).ok,false);
    assert.equal(local.books.find(b=>b.id===id).progress.page,12);
    assert.equal((await action('open-record',{bookId:id})).ok,true);
    assert.deepEqual(openedTabs.at(-1),{url:enrolled.book.url+'#page=12'});
    assert.equal((await action('set-native-progress-db',{path:''})).ok,false);
    assert.equal(local.books.find(b=>b.id===id).progress.page,12);
  }finally{globalThis.fetch=originalFetch;Object.defineProperty(globalThis,'navigator',navigatorDescriptor);}

});
