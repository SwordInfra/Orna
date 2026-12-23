import test from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory,IDBKeyRange} from 'fake-indexeddb';
import {openLibraryDatabase,createIndexedLibrary} from '../src/indexeddb-library.mjs';
import {migrateAccountLibrary} from '../src/indexeddb-migration.mjs';
import {openAccountLibrary,libraryStorageKey,LIBRARY_LAYOUT_KEY} from '../src/account-library-storage.mjs';
import {ACCOUNT_KEY,ACCOUNT_EPOCH_KEY} from '../src/account-client.mjs';
import {applyReadingReset} from '../src/reading-reset.mjs';
import {identity,bookKey,BOOK_INDEX,createRecordStore} from '../src/record-store.mjs';

const book=(id,extra={})=>({id,title:id,url:'https://example.invalid/'+id+'.pdf',tracked:true,shelfId:'reading',...extra});
const books=[book('z'),book('a',{readSeconds:300}),book('local',{url:'',type:'local',cloudLocalId:'local-id',readingStatus:'finished'})];
const values={[BOOK_INDEX]:books.map(identity),...Object.fromEntries(books.map(b=>[bookKey(b.id),b])),
  [bookKey('deleted')]:null,shelves:[{id:'reading',name:'Reading'}],coverStatuses:{z:{state:'ready'}},
  ornaCloudLibraryV1:{cursor:7},ornaCloudProgressV1:{pending:{z:3}},ornaPdfStorageV1:{},ornaCloudSyncStatusV1:{}};
async function fixture(){
  const data={[LIBRARY_LAYOUT_KEY]:{version:1},[ACCOUNT_EPOCH_KEY]:'guest-1',uiTheme:'dark'};
  const put=(owner,patch)=>Object.assign(data,Object.fromEntries(Object.entries(structuredClone(patch)).map(([key,value])=>[libraryStorageKey(owner,key),value])));
  put('guest',values);put('account:A',{[BOOK_INDEX]:[identity(book('a'))],[bookKey('a')]:book('a',{title:'A private'})});
  put('quarantine',{[BOOK_INDEX]:[identity(book('q'))],[bookKey('q')]:book('q')});
  const raw={
    getKeys:async()=>Object.keys(data),
    get:async keys=>Object.fromEntries((keys===null?Object.keys(data):Array.isArray(keys)?keys:[keys]).filter(k=>Object.hasOwn(data,k)).map(k=>[k,structuredClone(data[k])])),
    remove:async keys=>{for(const key of keys)delete data[key];}
  };
  const factory=new IDBFactory(),db=await openLibraryDatabase({factory});
  const lease=await openAccountLibrary(raw);
  const migrate=(options={})=>migrateAccountLibrary(db,raw,lease,{keyRange:IDBKeyRange,assertExclusive:async()=>{},...options});
  const library=createIndexedLibrary(db,lease,{keyRange:IDBKeyRange});
  return {data,raw,db,lease,library,migrate,put,factory};
}
const remaining=f=>Object.keys(f.data).filter(k=>k.startsWith('ornaLibrary:guest:'));
test('migration preserves order, metadata, counts, pathless PDFs and unrelated owners',async()=>{
  const f=await fixture();try{
    const before=structuredClone(f.data);
    const result=await f.migrate();
    assert.equal(result.phase,'complete');assert.equal(result.recordCount,3);
    assert.deepEqual(await f.library.list(),books);
    assert.deepEqual(await f.library.getMetadata(['shelves','coverStatuses','ornaCloudProgressV1','ornaCloudLibraryV1','ornaPdfStorageV1','ornaCloudSyncStatusV1']),
      Object.fromEntries(Object.entries(values).filter(([k])=>k!==BOOK_INDEX&&!k.startsWith('book:'))));
    assert.deepEqual((await f.library.query()).readingCounts,{all:3,unread:1,reading:1,finished:1});
    assert.deepEqual(remaining(f),[]);
    for(const [k,v] of Object.entries(before))if(!k.startsWith('ornaLibrary:guest:'))assert.deepEqual(f.data[k],v);
    await f.library.mutate({puts:[{...books[0],title:'new'}]});
    const revision=await f.library.revision();
    assert.deepEqual(await f.migrate(),result);
    assert.equal((await f.library.get('z')).title,'new');assert.equal(await f.library.revision(),revision);
  }finally{f.db.close();}
});
test('failure before copy commit leaves the old data intact and retry imports once',async()=>{
  const f=await fixture();try{
    const before=structuredClone(f.data),transaction=f.db.transaction.bind(f.db);
    f.db.transaction=(names,mode)=>{const tx=transaction(names,mode);
      if(mode==='readwrite'){const get=tx.objectStore.bind(tx);tx.objectStore=name=>{const store=get(name);
        if(name==='metadata')store.put=()=>{throw new DOMException('Injected quota error','QuotaExceededError');};return store;};}
      return tx;};
    await assert.rejects(f.migrate(),{name:'QuotaExceededError'});
    f.db.transaction=transaction;
    assert.deepEqual(f.data,before);assert.deepEqual(await f.library.list(),[]);
    assert.equal(await f.library.revision(),0);
    assert.equal((await f.migrate()).phase,'complete');
    assert.deepEqual(await f.library.list(),books);
  }finally{f.db.close();}
});
test('restart after copy and partial cleanup resumes without overwriting new IndexedDB data',async()=>{
  const f=await fixture();try{
    const before=structuredClone(f.data);
    let calls=0;
    await assert.rejects(f.migrate({assertExclusive:async()=>{if(++calls===3)throw Error('worker stopped');}}),/worker stopped/);
    assert.deepEqual(f.data,before);
    // An interruption while deleting old keys must leave the committed target authoritative.
    const remove=f.raw.remove;
    f.raw.remove=async keys=>{await remove(keys.slice(0,1));throw Error('cleanup interrupted');};
    await assert.rejects(f.migrate(),/cleanup interrupted/);
    assert.ok(remaining(f).length>0&&remaining(f).length<Object.keys(values).length);
    f.raw.remove=remove;
    await f.library.mutate({puts:[{...books[0],title:'updated after cutover'}]});
    f.db.close();
    const db=await openLibraryDatabase({factory:f.factory});
    try{
      const result=await migrateAccountLibrary(db,f.raw,f.lease,{keyRange:IDBKeyRange,assertExclusive:async()=>{}});
      assert.equal(result.phase,'complete');
      const library=createIndexedLibrary(db,f.lease,{keyRange:IDBKeyRange});
      assert.equal((await library.get('z')).title,'updated after cutover');
      assert.equal((await library.query()).total,3);assert.deepEqual(remaining(f),[]);
    }finally{db.close();}
  }finally{f.db.close();}
});
test('invalid source, source changes after copying and nonempty destination fail closed',async()=>{
  const malformed=await fixture();try{
    delete malformed.data[libraryStorageKey('guest',bookKey('a'))];
    const before=structuredClone(malformed.data);
    await assert.rejects(malformed.migrate(),/record\/index mismatch/);
    assert.deepEqual(malformed.data,before);
  }finally{malformed.db.close();}
  const changed=await fixture();try{
    let calls=0;
    await assert.rejects(changed.migrate({assertExclusive:async()=>{if(++calls===3)throw Error('interrupted');}}),/interrupted/);
    changed.put('guest',{[bookKey('z')]:{...books[0],title:'legacy changed'}});
    const before=structuredClone(changed.data);
    await assert.rejects(changed.migrate(),/source changed/i);
    assert.deepEqual(changed.data,before);
  }finally{changed.db.close();}
  const existing=await fixture();try{
    await existing.library.mutate({puts:[book('existing')]});
    await assert.rejects(existing.migrate(),/destination/i);
    assert.deepEqual(await existing.library.list(),[book('existing')]);
    assert.equal(remaining(existing).length,Object.keys(values).length);
  }finally{existing.db.close();}
});
test('scope changes and missing exclusive barrier never allow cleanup',async()=>{
  const f=await fixture();try{
    await assert.rejects(migrateAccountLibrary(f.db,f.raw,f.lease,{keyRange:IDBKeyRange}),/exclusive/i);
    let calls=0;
    await assert.rejects(f.migrate({assertExclusive:async()=>{if(++calls===3){
      f.data[ACCOUNT_KEY]={token:'a'.repeat(43),expiresAt:Date.now()+3600000,user:{id:'A'}};
      f.data[ACCOUNT_EPOCH_KEY]='A-1';
    }}}),/scope/i);
    assert.equal(remaining(f).length,Object.keys(values).length);
    const a=await openAccountLibrary(f.raw);
    const result=await migrateAccountLibrary(f.db,f.raw,a,{keyRange:IDBKeyRange,assertExclusive:async()=>{}});
    assert.equal(result.phase,'complete');assert.equal(remaining(f).length,Object.keys(values).length);
    assert.equal((await createIndexedLibrary(f.db,a,{keyRange:IDBKeyRange}).get('a')).title,'A private');
  }finally{f.db.close();}
});
test('after cutover changed or newly added legacy values block cleanup, not overwrite',async()=>{
  const f=await fixture();try{
    const original=f.raw.remove;
    f.raw.remove=async()=>{throw Error('cleanup unavailable');};
    await assert.rejects(f.migrate(),/cleanup unavailable/);
    f.raw.remove=original;
    await f.library.mutate({puts:[{...books[0],title:'new authority'}]});
    f.put('guest',{[bookKey('z')]:{...books[0],title:'unexpected legacy write'}});
    const before=structuredClone(f.data);
    await assert.rejects(f.migrate(),/source changed/i);
    assert.deepEqual(f.data,before);
    assert.equal((await f.library.get('z')).title,'new authority');
  }finally{f.db.close();}
});
test('empty owner migration commits without requiring a legacy index',async()=>{
  const f=await fixture();try{
    await f.raw.remove(remaining(f));
    assert.deepEqual(await f.migrate(),{version:1,phase:'complete',recordCount:0});
    assert.deepEqual(await f.library.list(),[]);
    assert.equal((await f.library.query()).total,0);
    await f.library.mutate({puts:[book('new')]});
    assert.equal((await f.migrate()).recordCount,0);
    assert.deepEqual(await f.library.list(),[book('new')]);
  }finally{f.db.close();}
});

test('a real reading reset migrates both null status values and keeps post-reset additions',async()=>{
  const f=await fixture();try{
    f.raw.set=async patch=>Object.assign(f.data,structuredClone(patch));
    f.data[ACCOUNT_KEY]={token:'a'.repeat(43),expiresAt:Date.now()+3600000,user:{id:'A'}};
    f.data[ACCOUNT_EPOCH_KEY]='A-1';
    const lease=await openAccountLibrary(f.raw);
    const records=createRecordStore(lease);
    const retained=book('new',{firstOpenedAt:101});
    await records.replace([book('a',{firstOpenedAt:99}),retained]);
    const cfg={userId:'A',mode:'orna_cloud',readingReset:{version:1,cleared_at:100,clearing:false}};
    await applyReadingReset({browser:{storage:{local:lease}},records,cfg,assertActive:lease.assertActive});
    const keys=['ornaPdfStorageV1','ornaCloudSyncStatusV1','ornaCloudProgressV1'];
    const expected={ornaPdfStorageV1:null,ornaCloudSyncStatusV1:null,ornaCloudProgressV1:cfg};
    assert.deepEqual(await lease.get(keys),expected);
    const result=await migrateAccountLibrary(f.db,f.raw,lease,{keyRange:IDBKeyRange,assertExclusive:async()=>{}});
    assert.equal(result.phase,'complete');
    const migrated=createIndexedLibrary(f.db,lease,{keyRange:IDBKeyRange});
    assert.deepEqual(await migrated.list(),[retained]);
    assert.deepEqual(await migrated.getMetadata(keys),expected);
    assert.deepEqual(await lease.get(keys),{});
  }finally{f.db.close();}
});

test('reset exceptions do not weaken validation or source verification',async()=>{
  const f=await fixture();try{
    f.put('guest',{ornaPdfStorageV1:null,ornaCloudSyncStatusV1:null,ornaCloudProgressV1:null});
    await assert.rejects(f.migrate(),/invalid ornaCloudProgressV1/);
    f.put('guest',{ornaCloudProgressV1:{},ornaCloudSyncStatusV1:false});
    await assert.rejects(f.migrate(),/invalid ornaCloudSyncStatusV1/);
    f.put('guest',{ornaCloudSyncStatusV1:{}});
    let calls=0;
    await assert.rejects(f.migrate({assertExclusive:async()=>{if(++calls===3)throw Error('interrupted');}}),/interrupted/);
    f.put('guest',{ornaPdfStorageV1:{}});
    await assert.rejects(f.migrate(),/source changed/i);
    assert.equal(remaining(f).length,Object.keys(values).length);
  }finally{f.db.close();}
});
