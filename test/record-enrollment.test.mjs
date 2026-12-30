import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {createLibraryController} from '../src/library-controller.mjs';
import {BOOK_INDEX,bookKey,createRecordStore} from '../src/record-store.mjs';
import {fixtureStorage} from './record-storage-fixture.mjs';

const tab={id:7,url:'https://example.test/new.pdf#page=7',title:'New'};
async function fixture(t,status){
  const reads=[],writes=[],listeners=[],installed=[];
  const data={books:[],shelves:[{id:'reading',name:'未分类'}]};
  const storage=fixtureStorage(data,{onRead:keys=>reads.push(...keys),onWrite:keys=>writes.push(keys)});
  const browser={
    storage:{local:storage},permissions:{contains:async()=>false},alarms:{},tabs:{get:async()=>tab,update:async(id,patch)=>({...tab,id,...patch})},
    runtime:{id:'test',onInstalled:{addListener:fn=>installed.push(fn)},getURL:path=>'chrome-extension://test/'+path,onMessage:{addListener:fn=>listeners.push(fn)}}
  };
  const controller=createLibraryController({
    browser,storage,records:createRecordStore(storage),lease:{owner:'guest',accessId:'test'},
    signal:new AbortController().signal,assertActive:async()=>{},dispose(){},
    pdfStorage:{open:async()=>null},cloudProgress:{status,isSyncing:()=>false,sync:async()=>{}}
  });
  t.after(()=>controller.dispose());
  await controller.ready;
  await setImmediate(); // Exclude the worker's one-time cover recovery scan.
  data.books=Array.from({length:100},(_,n)=>({
    id:'old'+n,url:'https://example.test/'+n+'.pdf',title:'Old '+n,kind:'pdf',type:'online',
    tracked:true,shelfId:'reading',progress:{page:n+1},libraryFieldTimes:{title:42}
  }));
  reads.length=writes.length=0;
  const send=(type,params={},namespace='weblibrary')=>new Promise(resolve=>{
    const sender={id:'test',url:browser.runtime.getURL('src/popup.html')};
    for(const fn of listeners)fn({namespace,type,accessId:'test',...params},sender,resolve);
  });
  return {send,data,reads,writes,storage,installed,browser};
}

test('PDF enrollment writes only the new record and an optional new category',async t=>{
  for(const create of [false,true]){
    const {send,data,reads,writes}=await fixture(t);
    const old=structuredClone(data.books);
    const response=await send(create?'create-category-and-enroll':'enroll-current',{tabId:tab.id,name:'Papers',title:'  我的读物  '});
    assert.equal(response.added,true,response.error);
    assert.equal(response.book.title,'我的读物');
    assert.equal(Object.hasOwn(response.book,'tab'),false);
    assert.equal(response.book.url,'https://example.test/new.pdf');
    assert.equal(response.book.shelfId,create?response.category.id:'reading');
    assert.deepEqual(data.books.slice(0,-1),old);
    assert.deepEqual(data.books.at(-1),response.book);
    assert.deepEqual(Object.keys(response.book.libraryFieldTimes).sort(),['category_id','reading_status','title']);
    assert.equal(reads.filter(k=>k===BOOK_INDEX||k.startsWith('book:old')).length,0);
    assert.deepEqual(writes[0].sort(),[bookKey(response.book.id),...(create?['shelves']:[])].sort());
  }
});

test('enrollment accepts an optional title and derives the current title or URL fallback when blank',async t=>{
  const {send,browser}=await fixture(t);
  browser.tabs.get=async()=>({...tab,url:'https://example.test/docs',title:'Page title'});
  const page=await send('enroll-current',{tabId:tab.id,title:'   '});
  assert.equal(page.book.title,'Page title');
  const link=await send('enroll-link',{url:'https://example.test/Some_Book.pdf',title:'  '});
  assert.equal(link.book.title,'Some Book');
  const titled=await send('enroll-link',{url:'https://example.test/notes',title:'  My notes  '});
  assert.equal(titled.book.title,'My notes');
  const longest='字'.repeat(1024);
  browser.extension={isAllowedFileSchemeAccess:async()=>true};
  const local=await send('create-category-and-enroll',{name:'Books',url:'file:///tmp/manual.pdf',title:' '+longest+' '});
  assert.equal(local.added,true,local.error);
  assert.equal(local.book.title,longest);
  assert.equal(local.book.shelfId,local.category.id);
});

test('invalid custom titles cannot leave an orphan record or category',async t=>{
  const {send,writes}=await fixture(t);
  for(const title of ['a'.repeat(1025),42]){
    for(const params of [{tabId:tab.id},{url:tab.url}]){
      const response=await send('create-category-and-enroll',{...params,name:'Papers',title});
      assert.equal(response.ok,false);
      assert.match(response.error,/1–1024/);
    }
  }
  assert.deepEqual(writes,[]);
});

test('both current-tab actions save a live suffixless MIME stream as a PDF and bind it without navigation',async t=>{
  const url='https://example.test/download?id=9';
  for(const type of ['enroll-current','create-category-and-enroll']){
    const {send,browser}=await fixture(t);
    const messages=[];
    browser.tabs.get=async()=>({...tab,url:url+'#page=7'});
    browser.mimeHandler={getMimeHandlerOptions:async()=>({enabled:true})};
    browser.runtime.sendMessage=async message=>{
      messages.push(message);
      return message.type==='mime-source'?{tabId:tab.id,accessId:'test',sourceUrl:url}:{accepted:true};
    };
    const result=await send(type,{tabId:tab.id,expectedUrl:url,name:'Papers',title:'Reader title'});
    assert.equal(result.added,true,result.error);
    assert.equal(result.book.title,'Reader title');
    assert.equal(result.book.kind,'pdf');
    assert.equal(result.book.url,url);
    assert.equal(result.book.shelfId,type==='enroll-current'?'reading':result.category.id);
    assert.equal(result.readerOpened,true);
    assert.deepEqual(messages,['mime-source','mime-enrolled'].map(type=>({namespace:'orna-reader',type,tabId:tab.id})));
  }
});

test('a live MIME tab and session are required for suffixless PDFs, including after a popup preview',async t=>{
  const url='https://example.test/download?id=9';
  const live={tabId:tab.id,accessId:'test',sourceUrl:url};
  for(const mismatch of [{tabId:99},{accessId:'prior'},{sourceUrl:url+'0'},{sourceUrl:'blob:capability'}]){
    const {send,browser,writes}=await fixture(t);
    browser.tabs.get=async()=>({...tab,url});
    browser.mimeHandler={};
    browser.runtime.sendMessage=async()=>({...live,...mismatch});
    const result=await send('create-category-and-enroll',{tabId:tab.id,name:'Papers',expectedUrl:url,expectedKind:'pdf'});
    assert.equal(result.ok,false);
    assert.deepEqual(writes,[]);
    const unverified=await send('enroll-current',{tabId:tab.id,kind:'pdf',sourceUrl:url});
    assert.equal(unverified.book.kind,'web');
  }
  const {send,browser,writes}=await fixture(t);
  let current={...tab,url};
  browser.tabs.get=async()=>current;
  browser.mimeHandler={};
  browser.runtime.sendMessage=async()=>{current={...current,pendingUrl:'https://example.test/other'};return live;};
  const changed=await send('enroll-current',{tabId:tab.id,expectedUrl:url});
  assert.equal(changed.ok,false);
  assert.deepEqual(writes,[]);
  const pasted=await send('enroll-link',{url,kind:'pdf',tabId:tab.id,sourceUrl:url});
  assert.equal(pasted.book.kind,'web');
});

test('duplicate add and category move read only the matching record and preserve its progress',async t=>{
  const {send,data,reads,writes}=await fixture(t);
  const original=structuredClone(data.books[9]);
  const url=original.url+'#page=8';
  const duplicate=await send('enroll-link',{url,title:'Do not rename'});
  assert.equal(duplicate.added,false,duplicate.error);
  assert.deepEqual(duplicate.book,original);
  assert.equal(writes.length,0);
  const moved=await send('create-category-and-enroll',{name:'Papers',url,title:'Do not rename'});
  assert.equal(moved.added,false,moved.error);
  assert.equal(moved.book.title,original.title);
  assert.equal(data.books.length,100);
  assert.equal(moved.book.shelfId,moved.category.id);
  assert.deepEqual(moved.book.progress,original.progress);
  assert.equal(data.books[9].libraryFieldTimes.title,42);
  assert.ok(data.books[9].libraryFieldTimes.category_id>42);
  assert.ok(writes.some(keys=>keys.length===2&&keys.includes(bookKey(original.id))&&keys.includes('shelves')));
  assert.deepEqual([...new Set(reads.filter(k=>k.startsWith('book:')))], [bookKey(original.id)]);
});

test('navigation to another URL before saving rejects the add and any new category',async t=>{
  const {send,writes}=await fixture(t);
  for(const type of ['enroll-current','create-category-and-enroll']){
    const response=await send(type,{tabId:tab.id,name:'Papers',expectedUrl:'https://example.test/previous.pdf'});
    assert.equal(response.ok,false);
    assert.match(response.error,/页面已变化/);
    assert.deepEqual(writes,[]);
  }
});

test('a mismatched indexed record cannot be moved to a new category',async t=>{
  const {send,data,storage,writes}=await fixture(t);
  const original=structuredClone(data);
  const read=storage.get;
  storage.get=async keys=>{
    const values=await read(keys);
    if(values['book:old9'])values['book:old9'].id='other';
    return values;
  };
  const result=await send('create-category-and-enroll',{name:'Papers',url:data.books[9].url});
  assert.equal(result.ok,false);
  assert.deepEqual(writes,[]);
  assert.deepEqual(data,original);
});

test('concurrent attempts enroll once without scanning or mutating untracked entries',async t=>{
  const {send,data}=await fixture(t);
  data.books.push({id:'untracked',tracked:false,url:'https://example.test/new.pdf'});
  const [first,second]=await Promise.all([send('enroll-current',{tabId:tab.id}),send('enroll-link',{url:tab.url})]);
  assert.equal(first.added,true);
  assert.equal(second.added,false);
  assert.deepEqual(second.book,first.book);
  assert.equal(data.books.filter(book=>book.tracked).length,101);
  assert.deepEqual(data.books.find(b=>b.id==='untracked'),{id:'untracked',tracked:false,url:'https://example.test/new.pdf'});
});

test('explicit adds interrupt cancellable background I/O before committing',async t=>{
  for(const type of ['enroll-current','enroll-link','enroll-online','create-category-and-enroll']){
    const started=Promise.withResolvers(),gate=Promise.withResolvers();
    const {send}=await fixture(t,signal=>{started.resolve(signal);return gate.promise;});
    const background=send('status',{},'orna-cloud');
    const signal=await started.promise;
    const operation=send(type,{tabId:tab.id,url:tab.url,name:'Papers'});
    const interrupted=signal.aborted;
    gate.resolve({});
    await background;
    assert.equal((await operation).added,true);
    assert.equal(interrupted,true,type);
  }
});

test('worker delegates the check and write in one transaction without consulting bookIndex',async t=>{
  const {send,storage,reads,writes}=await fixture(t);
  let committed;
  storage.enroll=async (url,prepare)=>{
    assert.equal(url,'https://example.test/new.pdf');
    const {book,shelves}=prepare(undefined,[{id:'reading',name:'Reading'}]);
    assert.equal(shelves.length,2);
    assert.equal(book.shelfId,shelves[1].id);
    committed=book;
    return {book,added:true};
  };
  const response=await send('create-category-and-enroll',{name:'Papers',tabId:tab.id});
  assert.equal(response.added,true,response.error);
  assert.ok(committed);
  assert.deepEqual(response.book,committed);
  assert.ok(!reads.includes(BOOK_INDEX));
  assert.deepEqual(writes,[]);
});

test('an install event checks the scoped library before presenting the first-run guide',async t=>{
  const {data,installed,storage}=await fixture(t);
  const written=Promise.withResolvers();
  const set=storage.set;
  storage.set=async patch=>{
    await set(patch);
    if(patch.welcomeIntroduced)written.resolve(patch);
  };
  installed[0]({reason:'install'});
  assert.deepEqual(await written.promise,{welcomeIntroduced:true});
  assert.equal(data.welcomeAuthorizationPending,undefined);
});
