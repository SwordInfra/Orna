import test from 'node:test';
import assert from 'node:assert/strict';
import {ACCOUNT_KEY,ACCOUNT_EPOCH_KEY,createAccountClient} from '../src/account-client.mjs';
import {initializeAccountLibraries,openAccountLibrary,LIBRARY_LAYOUT_KEY,libraryStorageKey} from '../src/account-library-storage.mjs';
import {createRecordStore,identity,bookKey,BOOK_INDEX} from '../src/record-store.mjs';

const account=id=>({user:{id,name:id,email:id+'@example.test'},token:'a'.repeat(43),refreshToken:'r'.repeat(43),scope:'device:'+id,expiresAt:Date.now()+3600000});
const book=(id,title)=>({id,title,url:'https://example.test/'+id+'.pdf',kind:'pdf',tracked:true,progress:{page:5}});
function fixture(initial={}){
  const data=structuredClone(initial);let fail=false;
  const raw={
    get:async keys=>structuredClone(keys===null?data:Object.fromEntries((Array.isArray(keys)?keys:[keys]).filter(k=>Object.hasOwn(data,k)).map(k=>[k,data[k]]))),
    set:async patch=>{if(fail){fail=false;throw Error('interrupted write');}Object.assign(data,structuredClone(patch));},
    remove:async keys=>{for(const k of Array.isArray(keys)?keys:[keys])delete data[k];}
  };
  return {raw,data,failNext:()=>{fail=true;}};
}
const seed=(b,extras={})=>({[BOOK_INDEX]:[identity(b)],[bookKey(b.id)]:b,shelves:[{id:'reading',name:'未分类'},{id:'private',name:'Private'}],coverStatuses:{[b.id]:{state:'ready'}},...extras});

test('A offline, explicit sign-out, guest, B and A re-login are independent, including identical record IDs',async()=>{
  const f=fixture();await initializeAccountLibraries(f.raw);
  f.data[ACCOUNT_KEY]=account('A');
  const a=await openAccountLibrary(f.raw),ar=createRecordStore(a);
  const secret=book('same','A secret');
  await ar.replace([secret],{shelves:[{id:'reading',name:'A category'}],ornaCloudProgressV1:{userId:'A',known:{pending:1}}});
  f.data[ACCOUNT_KEY].expiresAt=0;
  assert.equal((await ar.list()).books[0].title,'A secret');
  delete f.data[ACCOUNT_KEY];
  const guest=await openAccountLibrary(f.raw),gr=createRecordStore(guest);
  assert.deepEqual((await gr.list(['shelves','ornaCloudProgressV1'])).books,[]);
  assert.equal(await gr.get(secret.id),undefined);
  assert.equal((await guest.get('ornaCloudProgressV1')).ornaCloudProgressV1,undefined);
  await assert.rejects(ar.list(),/scope/i);
  await assert.rejects(ar.replace([book('new','stale')]),/scope/i);
  await gr.replace([book('same','Guest')]);
  f.data[ACCOUNT_KEY]=account('B');
  const b=await openAccountLibrary(f.raw),br=createRecordStore(b);
  assert.deepEqual((await br.list()).books,[]);
  await br.replace([book('same','B secret')]);
  await assert.rejects(gr.list(),/scope/i);
  f.data[ACCOUNT_KEY]={...account('A'),scope:'device:new-login'};
  const restored=await openAccountLibrary(f.raw),rr=createRecordStore(restored);
  assert.deepEqual((await rr.list(['shelves','ornaCloudProgressV1'])).books,[secret]);
  assert.equal((await restored.get('ornaCloudProgressV1')).ornaCloudProgressV1.known.pending,1);
  await assert.rejects(ar.list(),/scope/i);
  delete f.data[ACCOUNT_KEY];
  assert.equal((await createRecordStore(await openAccountLibrary(f.raw)).list()).books[0].title,'Guest');
});

test('legacy account hints are not proof of ownership; a mixed shared library never migrates to another account',async()=>{
  const secret=book('private','Private');
  const f=fixture(seed(secret,{[ACCOUNT_KEY]:account('A'),ornaCloudLibraryV1:{userId:'A',pending:{x:1}}}));
  await initializeAccountLibraries(f.raw);
  assert.equal(f.data[BOOK_INDEX],undefined);
  assert.equal(f.data[bookKey(secret.id)],undefined);
  assert.deepEqual(f.data[LIBRARY_LAYOUT_KEY],{version:1,legacyOwner:'quarantine'});
  assert.deepEqual(f.data[libraryStorageKey('quarantine',bookKey(secret.id))],secret);
  assert.deepEqual((await createRecordStore(await openAccountLibrary(f.raw)).list()).books,[]);
  delete f.data[ACCOUNT_KEY];
  assert.deepEqual((await createRecordStore(await openAccountLibrary(f.raw)).list()).books,[]);
});

test('ambiguous legacy ownership is quarantined instead of leaked or guessed; migration retries safely',async()=>{
  const secret=book('private','Private'),f=fixture(seed(secret));
  f.failNext();await assert.rejects(initializeAccountLibraries(f.raw));
  assert.equal(f.data[LIBRARY_LAYOUT_KEY],undefined);
  assert.deepEqual(f.data[bookKey(secret.id)],secret);
  await initializeAccountLibraries(f.raw);
  assert.deepEqual(f.data[libraryStorageKey('quarantine',bookKey(secret.id))],secret);
  assert.equal(f.data[bookKey(secret.id)],undefined);
  assert.deepEqual((await createRecordStore(await openAccountLibrary(f.raw)).list()).books,[]);
  f.data[ACCOUNT_KEY]=account('A');
  assert.deepEqual((await createRecordStore(await openAccountLibrary(f.raw)).list()).books,[]);
  await initializeAccountLibraries(f.raw);
  assert.deepEqual(f.data[libraryStorageKey('quarantine',bookKey(secret.id))],secret);
});

test('unverified legacy credential does not expose an account partition',async()=>{
  const f=fixture({[ACCOUNT_KEY]:{token:'a'.repeat(43),expiresAt:Date.now()+3600000}});
  await initializeAccountLibraries(f.raw);
  await assert.rejects(openAccountLibrary(f.raw),/identity/i);
});

test('scope access cannot read or mutate arbitrary raw keys or another account',async()=>{
  const f=fixture();await initializeAccountLibraries(f.raw);
  f.data[ACCOUNT_KEY]=account('A');const a=await openAccountLibrary(f.raw);
  await assert.rejects(a.get(libraryStorageKey('account:B','book:secret')),/key/i);
  await assert.rejects(a.set({[ACCOUNT_KEY]:account('B')}),/key/i);
  await assert.rejects(a.get(null),/key/i);
});

test('authentication epoch rejects stale guest handles across a full sign-in/sign-out cycle, and rotation preserves account handles',async()=>{
  const f=fixture();await initializeAccountLibraries(f.raw);
  f.data[ACCOUNT_EPOCH_KEY]='first';const guest=await openAccountLibrary(f.raw);
  f.data[ACCOUNT_KEY]=account('A');f.data[ACCOUNT_EPOCH_KEY]='second';
  const a=await openAccountLibrary(f.raw);
  await a.set({shelves:[{id:'reading',name:'A'}]});
  f.data[ACCOUNT_KEY]={...account('A'),token:'b'.repeat(43),expiresAt:0};
  assert.equal((await a.get('shelves')).shelves[0].name,'A');
  delete f.data[ACCOUNT_KEY];f.data[ACCOUNT_EPOCH_KEY]='third';
  await assert.rejects(guest.get('shelves'),/scope/i);
  await assert.rejects(a.get('shelves'),/scope/i);
  assert.deepEqual(await (await openAccountLibrary(f.raw)).get('shelves'),{});
});

test('actual offline sign-out locks an open account handle before remote revocation succeeds',async()=>{
  const f=fixture();await initializeAccountLibraries(f.raw);
  f.data[ACCOUNT_KEY]=account('A');f.data[ACCOUNT_EPOCH_KEY]='signed-in';
  const lease=await openAccountLibrary(f.raw);
  const ar=createRecordStore(lease);await ar.replace([book('secret','Private')]);
  const client=createAccountClient({runtime:{id:'fixture'},storage:{local:f.raw}},async()=>{throw Error('offline');});
  const result=await client.signOut();
  assert.equal(result.state,'signed-out');
  assert.equal(result.revoked,false);
  assert.notEqual(f.data[ACCOUNT_EPOCH_KEY],'signed-in');
  assert.deepEqual((await createRecordStore(await openAccountLibrary(f.raw)).list()).books,[]);
  await assert.rejects(ar.list(),/scope/i);
  assert.equal(f.data[libraryStorageKey('account:A',bookKey('secret'))].title,'Private');
});

test('in-flight scoped read discards account data when logout wins before completion',async()=>{
  const f=fixture();await initializeAccountLibraries(f.raw);
  f.data[ACCOUNT_KEY]=account('A');f.data[ACCOUNT_EPOCH_KEY]='before';
  const lease=await openAccountLibrary(f.raw);
  await lease.set({shelves:[{id:'private',name:'Secret'}]});
  const get=f.raw.get;
  let release,started;
  const entered=new Promise(resolve=>started=resolve);
  const gate=new Promise(resolve=>release=resolve);
  f.raw.get=async keys=>{
    const result=await get(keys);
    if(Array.isArray(keys)&&keys.includes(libraryStorageKey('account:A','shelves'))){started();await gate;}
    return result;
  };
  const pending=lease.get('shelves');
  await entered;
  delete f.data[ACCOUNT_KEY];f.data[ACCOUNT_EPOCH_KEY]='after';
  release();
  await assert.rejects(pending,/scope/i);
});

test('interrupted legacy cleanup does not duplicate data or re-import an old root record',async()=>{
  const secret=book('private','Private');
  const f=fixture(seed(secret));
  const remove=f.raw.remove;
  let fail=true;
  f.raw.remove=async keys=>{if(fail){fail=false;throw Error('interrupted cleanup');}return remove(keys);};
  await assert.rejects(initializeAccountLibraries(f.raw),/cleanup/);
  assert.equal(f.data[LIBRARY_LAYOUT_KEY].version,1);
  assert.deepEqual(f.data[libraryStorageKey('quarantine',bookKey(secret.id))],secret);
  f.data[bookKey(secret.id)]={...secret,title:'stale legacy value'};
  await initializeAccountLibraries(f.raw);
  assert.deepEqual(f.data[libraryStorageKey('quarantine',bookKey(secret.id))],secret);
  assert.equal(f.data[bookKey(secret.id)],undefined);
  assert.deepEqual((await createRecordStore(await openAccountLibrary(f.raw)).list()).books,[]);
});

test('incremental reader cannot return cached account records after a scope change',async()=>{
  const {createLibrarySnapshotReader}=await import('../src/record-store.mjs');
  const f=fixture();await initializeAccountLibraries(f.raw);
  f.data[ACCOUNT_KEY]=account('A');f.data[ACCOUNT_EPOCH_KEY]='a';
  const store=createRecordStore(await openAccountLibrary(f.raw));
  await store.replace([book('secret','A secret')]);
  const reader=createLibrarySnapshotReader(store);
  assert.equal((await reader.read()).books[0].title,'A secret');
  f.data[ACCOUNT_KEY]=account('B');f.data[ACCOUNT_EPOCH_KEY]='b';
  await assert.rejects(reader.read([],{full:false}),/scope/i);
});

test('initialized account layout startup removes leftover root keys without loading any scoped records',async()=>{
 const data={ [LIBRARY_LAYOUT_KEY]:{version:1,legacyOwner:'quarantine'},bookIndex:[],[bookKey('legacy')]:{id:'legacy'},
  [libraryStorageKey('account:A',bookKey('secret'))]:{id:'secret',title:'Private'} };
 const reads=[],removes=[];
 const raw={
  getKeys:async()=>Object.keys(data),
  get:async keys=>{reads.push(keys);return structuredClone(keys===null?data:Object.fromEntries((Array.isArray(keys)?keys:[keys]).filter(k=>Object.hasOwn(data,k)).map(k=>[k,data[k]])));},
  set:async patch=>Object.assign(data,patch),
  remove:async keys=>{removes.push(keys);for(const key of keys)delete data[key];}
 };
 assert.equal((await initializeAccountLibraries(raw)).version,1);
 assert.deepEqual(reads,[LIBRARY_LAYOUT_KEY]);
 assert.deepEqual(removes,[[BOOK_INDEX,bookKey('legacy')]]);
 assert.equal(data[libraryStorageKey('account:A',bookKey('secret'))].title,'Private');
});
