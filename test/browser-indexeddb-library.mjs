// Run the actual storage core in Chromium, not a polyfilled transaction.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {mkdtemp,writeFile,cp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';

const root=await mkdtemp(join(tmpdir(),'orna-indexeddb-core-'));
const extension=join(root,'extension');
let context;
try{
  await cp('src',join(extension,'src'),{recursive:true});
  await writeFile(join(extension,'manifest.json'),JSON.stringify({manifest_version:3,name:'Orna indexed storage fixture',version:'1.0.0',permissions:['storage'],background:{service_worker:'worker.js'}}));
  await writeFile(join(extension,'worker.js'),'chrome.runtime.onInstalled.addListener(()=>{});');
  await writeFile(join(extension,'index.html'),'<!doctype html><title>Indexed library fixture</title>');
  context=await chromium.launchPersistentContext(join(root,'profile'),{channel:'chromium',headless:true,
    ...(process.env.WEBLIBRARY_CHROME?{executablePath:process.env.WEBLIBRARY_CHROME}:{}),
    args:['--no-sandbox','--disable-extensions-except='+extension,'--load-extension='+extension,'--host-resolver-rules=MAP * ~NOTFOUND','--no-proxy-server'],
    ignoreDefaultArgs:['--disable-extensions']});
  const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker');
  const page=await context.newPage();
  await page.goto('chrome-extension://'+new URL(worker.url()).host+'/index.html');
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
  console.log('Native IndexedDB transaction, counters, scope, migration recovery and restart checks passed.');
}finally{await context?.close();await rm(root,{recursive:true,force:true});}
