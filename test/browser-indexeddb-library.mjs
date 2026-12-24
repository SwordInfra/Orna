// Run the actual storage core in Chromium, not a polyfilled transaction.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {mkdtemp,writeFile,cp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {generateKeyPairSync,createHash} from 'node:crypto';

const root=await mkdtemp(join(tmpdir(),'orna-indexeddb-core-'));
const extension=join(root,'extension');
let context;
try{
  await cp('src',join(extension,'src'),{recursive:true});
  await cp('test/browser-library-access.mjs',join(extension,'src/_test-library-access.mjs'));
  // This is a disposable fixture public key, not the product signing key.
  // No worker startup event is needed to discover the fixture extension ID.
  const {publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
  const der=publicKey.export({type:'spki',format:'der'});
  const id=createHash('sha256').update(der).digest('hex').slice(0,32).replace(/[0-9a-f]/g,d=>String.fromCharCode(97+parseInt(d,16)));
  await writeFile(join(extension,'manifest.json'),JSON.stringify({manifest_version:3,name:'Orna indexed storage fixture',version:'1.0.0',permissions:['storage'],key:der.toString('base64')}));
  await writeFile(join(extension,'index.html'),'<!doctype html><title>Indexed library fixture</title>');
  context=await chromium.launchPersistentContext(join(root,'profile'),{channel:'chromium',headless:true,
    ...(process.env.WEBLIBRARY_CHROME?{executablePath:process.env.WEBLIBRARY_CHROME}:{}),
    args:['--no-sandbox','--disable-extensions-except='+extension,'--load-extension='+extension,'--host-resolver-rules=MAP * ~NOTFOUND','--no-proxy-server'],
    ignoreDefaultArgs:['--disable-extensions']});
  const page=await context.newPage();
  await page.goto('chrome-extension://'+id+'/index.html');
  // The same fixture must read the old shared payload, a scoped legacy
  // library, and its authoritative post-upgrade contents without a reload.
  assert.equal(await page.evaluate(async()=>{
    const {storage}=await import('/src/_test-library-access.mjs');
    return await storage()===chrome.storage.local;
  }),true);
  const result=await page.evaluate(async()=>{
    const {openLibraryDatabase,createIndexedLibrary}=await import('/src/indexeddb-library.mjs');
    const {initializeAccountLibraries,openAccountLibrary,libraryStorageKey}=await import('/src/account-library-storage.mjs');
    const {migrateAccountLibrary}=await import('/src/indexeddb-migration.mjs');
    const {identity,bookKey,BOOK_INDEX}=await import('/src/record-store.mjs');
    const {ACCOUNT_KEY,ACCOUNT_EPOCH_KEY}=await import('/src/account-client.mjs');
    await initializeAccountLibraries(chrome.storage.local);
    await chrome.storage.local.set({[ACCOUNT_EPOCH_KEY]:'guest'});
    const db=await openLibraryDatabase(),guest=createIndexedLibrary(db,await openAccountLibrary(chrome.storage.local));
    const books=Array.from({length:1000},(_,i)=>({id:String(i),tracked:true,url:'https://example.invalid/'+i+'.pdf',
      title:'Record '+i,kind:'pdf',shelfId:'reading',lastOpenedAt:i,readSeconds:i%2?300:0}));
    await guest.mutate({puts:books,metadata:{shelves:[{id:'reading'}]}});
    await Promise.all(books.slice(0,10).map(book=>guest.mutate({puts:[{...book,readingStatus:'finished'}]})));
    const reading=await guest.query({readingView:'finished',pageSize:5,categories:['reading']});
    // Throw after a real record write, while the transaction is still active.
    const original=db.transaction.bind(db);
    db.transaction=(names,mode)=>{
      const tx=original(names,mode);
      if(mode==='readwrite'){
        const objectStore=tx.objectStore.bind(tx);
        tx.objectStore=name=>{
          const store=objectStore(name);
          if(name==='metadata')store.put=()=>{throw new DOMException('Injected quota failure','QuotaExceededError');};
          return store;
        };
      }
      return tx;
    };
    let rollback=false;
    try{await guest.mutate({puts:[{...books[999],title:'Not committed'}],metadata:{shelves:[]}});}
    catch(e){rollback=e.name==='QuotaExceededError';}
    db.transaction=original;
    const title=(await guest.get('999')).title;
    await chrome.storage.local.set({[ACCOUNT_KEY]:{token:'a'.repeat(43),expiresAt:Date.now()+3600000,user:{id:'A'}},[ACCOUNT_EPOCH_KEY]:'A'});
    const a=createIndexedLibrary(db,await openAccountLibrary(chrome.storage.local));
    await a.mutate({puts:[{...books[999],title:'Private account A'}]});
    let rejected=false;try{await guest.get('999');}catch{rejected=true;}
    const other=await a.query();
    db.close();
    const reopened=await openLibraryDatabase(),again=createIndexedLibrary(reopened,await openAccountLibrary(chrome.storage.local));
    const restored=await again.get('999');
    // Real chrome.storage.local -> real IndexedDB, with interrupted cleanup
    // and a subsequent authoritative edit before reopening the database.
    await chrome.storage.local.set({[ACCOUNT_KEY]:{token:'b'.repeat(43),expiresAt:Date.now()+3600000,user:{id:'B'}},[ACCOUNT_EPOCH_KEY]:'B'});
    const lease=await openAccountLibrary(chrome.storage.local);
    const legacy=books.slice(0,700);
    const scoped=key=>libraryStorageKey(lease.owner,key);
    await lease.set({[BOOK_INDEX]:legacy.map(identity),...Object.fromEntries(legacy.map(b=>[bookKey(b.id),b])),
      shelves:[{id:'reading',name:'Reading'}],ornaCloudProgressV1:{pending:{'0':3}}});
    const {records}=await import('/src/_test-library-access.mjs');
    globalThis.beforeCutover=await records();
    if((await globalThis.beforeCutover.get('0'))?.title!==legacy[0].title)throw Error('Missing legacy record');
    const raw={
      getKeys:()=>chrome.storage.local.getKeys(),
      get:keys=>chrome.storage.local.get(keys),
      remove:async keys=>{await chrome.storage.local.remove(keys.slice(0,3));throw Error('cleanup interrupted');}
    };
    let interrupted=false;
    try{await migrateAccountLibrary(reopened,raw,lease,{assertExclusive:async()=>{}});}
    catch(e){interrupted=e.message==='cleanup interrupted';}
    const b=createIndexedLibrary(reopened,lease);
    await b.mutate({puts:[{...legacy[0],title:'Updated after cutover'}]});
    reopened.close();
    const resumed=await openLibraryDatabase();
    const migration=await migrateAccountLibrary(resumed,chrome.storage.local,lease,{assertExclusive:async()=>{}});
    const migrated=createIndexedLibrary(resumed,lease);
    const remaining=(await chrome.storage.local.getKeys()).filter(key=>key.startsWith(scoped('')));
    const migratedResult={interrupted,phase:migration.phase,count:(await migrated.query()).total,
      title:(await migrated.get('0')).title,pending:(await migrated.getMetadata(['ornaCloudProgressV1'])).ornaCloudProgressV1.pending['0'],remaining:remaining.length};
    resumed.close();
    return {revision:reading.revision,total:reading.total,ids:reading.items.map(b=>b.id),counts:reading.readingCounts,
      rollback,title,rejected,other:other.total,restored:restored.title,migratedResult};
  });
  assert.deepEqual(result,{revision:11,total:10,ids:['9','8','7','6','5'],
    counts:{all:1000,unread:495,reading:495,finished:10},rollback:true,title:'Record 999',
    rejected:true,other:1,restored:'Private account A',
    migratedResult:{interrupted:true,phase:'complete',count:700,title:'Updated after cutover',pending:3,remaining:0}});
  assert.equal(await page.evaluate(async()=>(await globalThis.beforeCutover.get('0'))?.title),'Updated after cutover');
  // Independent extension documents, independent IDB connections, one
  // native Web Locks namespace. A queued write must route after cutover.
  const second=await context.newPage();
  await second.goto(page.url());
  await page.evaluate(async()=>{
    const {ACCOUNT_KEY,ACCOUNT_EPOCH_KEY}=await import('/src/account-client.mjs');
    const {openLibraryDatabase}=await import('/src/indexeddb-library.mjs');
    const {openRoutedAccountLibrary}=await import('/src/indexeddb-routing.mjs');
    const {createRecordStore,bookKey}=await import('/src/record-store.mjs');
    await chrome.storage.local.set({[ACCOUNT_KEY]:{token:'c'.repeat(43),expiresAt:Date.now()+3600000,user:{id:'C'}},[ACCOUNT_EPOCH_KEY]:'C'});
    let release,entered;
    const gate=new Promise(resolve=>release=resolve),started=new Promise(resolve=>entered=resolve);
    let blocked=false;
    const raw={get:keys=>chrome.storage.local.get(keys),getKeys:()=>chrome.storage.local.getKeys(),
      remove:keys=>chrome.storage.local.remove(keys),
      set:async patch=>{if(blocked){entered();await gate;}await chrome.storage.local.set(patch);}};
    const db=await openLibraryDatabase(),lease=await openRoutedAccountLibrary(raw,{db});
    const book={id:'shared',tracked:true,url:'https://example.invalid/shared.pdf',title:'Original'};
    const store=createRecordStore(lease);
    await store.replace([book]);blocked=true;
    const pending=lease.set({[bookKey(book.id)]:{...book,title:'In-flight legacy write'}});
    globalThis.routingFixture={db,lease,book,bookKey,release,pending};
    await started;
  });
  await second.evaluate(async()=>{
    const {openLibraryDatabase}=await import('/src/indexeddb-library.mjs');
    const {openRoutedAccountLibrary}=await import('/src/indexeddb-routing.mjs');
    const db=await openLibraryDatabase(),lease=await openRoutedAccountLibrary(chrome.storage.local,{db});
    globalThis.routingMigration={db,lease,pending:lease.migrate()};
  });
  await second.waitForFunction(async()=>{
    const {pending}=await navigator.locks.query();
    return pending.some(lock=>lock.name==='orna-library-storage:account%3AC'&&lock.mode==='exclusive');
  });
  await page.evaluate(()=>{
    const f=globalThis.routingFixture;
    f.after=f.lease.set({[f.bookKey(f.book.id)]:{...f.book,title:'Queued after cutover'}});
    f.release();
  });
  const migration=await second.evaluate(async()=>await globalThis.routingMigration.pending);
  assert.equal(migration.phase,'complete');
  const routed=await page.evaluate(async()=>{
    const f=globalThis.routingFixture;
    await Promise.all([f.pending,f.after]);
    const key=f.bookKey(f.book.id),data=await f.lease.get(key);
    const remaining=(await chrome.storage.local.getKeys()).filter(key=>key.startsWith('ornaLibrary:account%3AC:'));
    f.db.close();
    return {title:data[key].title,remaining:remaining.length};
  });
  assert.deepEqual(routed,{title:'Queued after cutover',remaining:0});
  await second.evaluate(()=>globalThis.routingMigration.db.close());
  assert.equal(await page.evaluate(async()=>{
    const {records}=await import('/src/_test-library-access.mjs');
    return (await (await records()).get('shared'))?.title;
  }),'Queued after cutover');
  await assert.rejects(page.evaluate(()=>globalThis.beforeCutover.get('0')),/scope changed/);

  // Exercise the actual application-facing service and page adapters,
  // including Reader policy and committed change delivery, not only the core.
  await page.evaluate(async()=>{
    const {ACCOUNT_KEY,ACCOUNT_EPOCH_KEY,createAccountClient}=await import('/src/account-client.mjs');
    const {createAccountLibraryServices}=await import('/src/account-library-services.mjs');
    await chrome.storage.local.set({[ACCOUNT_KEY]:{token:'d'.repeat(43),expiresAt:Date.now()+3600000,user:{id:'D'},scope:'device:D'},[ACCOUNT_EPOCH_KEY]:'D'});
    const offline=async()=>{throw Error('offline');};
    const client=createAccountClient(chrome,offline);
    const services=await createAccountLibraryServices(chrome,client,{fetcher:offline});
    const book={id:'app',tracked:true,url:'https://example.invalid/app.pdf',title:'Legacy app',kind:'pdf',shelfId:'reading'};
    await services.records.replace([book],{shelves:[{id:'reading',name:'Reading'}]});
    globalThis.appFixture={services,client,book};
  });
  await second.evaluate(async()=>{
    const {createPageLibrary}=await import('/src/page-library.mjs');
    const events=[];
    const pageLibrary=await createPageLibrary(chrome,{invalidate:()=>events.push({discarded:true})});
    pageLibrary.api.storage.onChanged.addListener(changes=>events.push(changes));
    globalThis.appPage={pageLibrary,events};
  });
  await page.evaluate(async()=>{
    const {services,book}=globalThis.appFixture;
    await services.lease.migrate();
    await services.records.update({...book,title:'Committed app'},book,{
      ornaCloudProgressV1:{userId:'D',settingsScope:'device:D',readerPolicy:{enabled:true,validUntil:Date.now()+600000}}
    });
  });
  await second.waitForFunction(()=>globalThis.appPage.events.some(e=>e['book:app']?.newValue?.title==='Committed app'));
  const application=await second.evaluate(async()=>{
    const {pageLibrary,events}=globalThis.appPage;
    const {createRecordStore}=await import('/src/record-store.mjs');
    const {readerAccess}=await import('/src/reader/runtime.mjs');
    const book=await createRecordStore(pageLibrary.api.storage.local).get('app');
    const grant=await readerAccess(chrome,'edge');
    return {title:book.title,reader:grant.allowed,
      reset:events.some(e=>e.libraryReset===true),
      metadata:events.some(e=>e.ornaCloudProgressV1?.newValue?.userId==='D')};
  });
  assert.deepEqual(application,{title:'Committed app',reader:true,reset:true,metadata:true});
  await page.evaluate(async()=>{
    const {services,client}=globalThis.appFixture;
    await services.storage.set({ornaCloudProgressV1:{userId:'D',settingsScope:'device:D',readerPolicy:{enabled:false,validUntil:Date.now()+600000}}});
    const {readerAccess}=await import('/src/reader/runtime.mjs');
    if((await readerAccess(chrome,'edge')).allowed)throw Error('Reader policy update not visible');
    const {createCloudProgress}=await import('/src/cloud-progress.mjs');
    const cutoff=Date.now();
    await services.records.replace([await services.records.get('app'),
      {...globalThis.appFixture.book,id:'offline',firstOpenedAt:cutoff+1}],{
      'readingSummary:2026-05-10':{seconds:60,activeDays:1},'readingCloudSummary:2026':{seconds:80,activeDays:1}
    });
    const progress=createCloudProgress(services.browser,async()=>Response.json({
      user_id:'D',sync_mode:'off',reading_reset:{version:1,cleared_at:cutoff,clearing:false}
    }));
    await progress.refreshSettings();
    if(await services.records.get('app')||!(await services.records.get('offline')))throw Error('Incorrect account membership');
    const keys=await services.storage.activityKeys();
    if(keys.some(k=>k.includes('2026')))throw Error('Old history keys survived account clear');
    if((await services.storage.get('ornaCloudProgressV1')).ornaCloudProgressV1.readingReset.version!==1)throw Error('Missing reading reset');
  });
  await second.waitForFunction(()=>globalThis.appPage.events.some(e=>e['book:app']?.oldValue&&!e['book:app'].newValue));
  await page.evaluate(async()=>{
    const {client,services}=globalThis.appFixture;
    await client.signOut();services.dispose();
  });
  await second.waitForFunction(()=>globalThis.appPage.events.some(e=>e.discarded));
  await second.close();
  console.log('Native IndexedDB transaction, counters, scope, migration recovery, restart, cross-page routing and application notifications checks passed.');
}finally{await context?.close();await rm(root,{recursive:true,force:true});}
