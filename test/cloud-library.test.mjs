import {createRecordStore} from '../src/record-store.mjs';
import {fixtureStorage} from './record-storage-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createCloudLibrary,LIBRARY_KEY} from '../src/cloud-library.mjs';
import {ACCOUNT_KEY} from '../src/account-client.mjs';
import {getReadingStatus,promoteReadingStatus,updateReadingStatus} from '../src/reading-status.mjs';
const clone=structuredClone;
const category={id:crypto.randomUUID(),name:'Books'};
const book=(url,extra={})=>({id:crypto.randomUUID(),tracked:true,kind:'pdf',type:'online',url,title:'Book',shelfId:category.id,firstOpenedAt:1,lastOpenedAt:1,openCount:1,readSeconds:0,...extra});
const base=()=>({books:[],shelves:[{id:'reading',name:'未分类'}]});
function fixture(){
  const accounts=new Map();let fail=false, lose=false, quota=false;
  const calls=[];
  const request=async(user,op,body)=>{
    calls.push({user,op,body:clone(body)});
    if(fail)throw Error('offline');
    const server=accounts.get(user)||{consent:false,seq:0,rows:new Map()};accounts.set(user,server);
    if(op==='consent'){server.consent=true;return {version:1};}
    if(!server.consent)return {consentRequired:true};
    if(op==='list'){
      if(body.after>server.seq)throw Object.assign(Error('Invalid cursor'),{code:'invalid_cursor'});
      const rows=[...server.rows.values()].filter(r=>r.sequence>body.after).sort((a,b)=>a.sequence-b.sequence);
      const records=rows.slice(0,20);return clone({records,next_cursor:records.at(-1)?.sequence??body.after,has_more:rows.length>20});
    }
    const results=body.changes.map(c=>{
      const old=server.rows.get(c.key);
      if(quota&&!old&&c.payload)return {key:c.key,status:'quota',record:null};
      if((old?.revision||0)!==c.base_revision||(!old&&c.payload===null))return {key:c.key,status:'conflict',record:old||null};
      if(old?.deleted_at!==undefined&&old.payload===null&&
        (c.payload?c.payload.kind!=='record'||c.payload.created_at<=old.deleted_at:!(c.deleted_at>old.deleted_at)))return {key:c.key,status:'conflict',record:old};
      if(c.payload===null&&c.deleted_at!==undefined&&old?.payload?.kind==='record'&&old.payload.created_at>c.deleted_at)return {key:c.key,status:'conflict',record:old};
      const record={key:c.key,payload:c.payload,revision:c.base_revision+1,sequence:++server.seq,mutation_id:c.mutation_id,updated_at:10,field_times:c.field_times??null,...(c.deleted_at!==undefined?{deleted_at:c.deleted_at}:{})};
      if(c.payload?.kind==='record'){
        const prior=old?.payload?.created_at===c.payload.created_at?old.last_read_at:undefined;
        const latest=Math.max(prior??0,c.last_read_at??0);
        if(latest)record.last_read_at=latest;
      }
      server.rows.set(c.key,record);return {key:c.key,status:'applied',record};
    });
    if(lose){lose=false;throw Error('response lost');}
    return clone({results});
  };
  function device(initial=base()){
    const data={...clone(initial),[ACCOUNT_KEY]:{token:'a'.repeat(43),expiresAt:Date.now()+1e6}};
    const storage=fixtureStorage(data);
    const client=createCloudLibrary(storage);
    const sync=(options={})=>client.sync({userId:'a',mode:'orna_cloud',active:async()=>true,request:(op,body)=>request('a',op,body),...options});
    async function remove(id,now){const books=data.books.filter(b=>b.id!==id);await createRecordStore(storage).replace(books,await client.deletionPatch({books:data.books.filter(b=>b.id===id),now}));}
    return {data,client,sync,remove};
  }
  return {device,calls,accounts,request,setFail:v=>fail=v,lose:()=>lose=true,setQuota:v=>quota=v};
}
test('only explicit reading times travel as optional top-level record metadata',async()=>{
  const f=fixture(),books=[
    book('https://example.test/web',{kind:'web',lastReadAt:101,lastOpenedAt:9999,libraryFieldTimes:{title:8}}),
    book('file:///home/a.pdf',{type:'local',lastReadAt:102}),
    book('https://example.test/online.pdf',{lastReadAt:103}),
    book('https://example.test/legacy.pdf',{lastOpenedAt:9999,readSeconds:50,progress:{page:8,operationAt:104}}),
    book('https://example.test/invalid.pdf',{lastReadAt:-1}),
    book('https://example.test/untracked.pdf',{tracked:false,lastReadAt:105})];
  const a=f.device({books,shelves:[...base().shelves,category]}),b=f.device();
  await a.sync({consent:true});
  const changes=f.calls.find(c=>c.op==='push').body.changes;
  assert.deepEqual(changes.filter(c=>'last_read_at' in c).map(c=>c.last_read_at),[101,102,103]);
  assert.ok(changes.every(c=>!('last_read_at' in c.payload)&&!('last_read_at' in (c.field_times||{}))));
  assert.ok(changes.every(c=>!('lastOpenedAt' in c.payload)&&!('last_opened_at' in c)));
  await b.sync();
  assert.deepEqual(b.data.books.map(b=>b.lastReadAt),[101,102,103,undefined,undefined]);
  assert.ok(b.data.books.every(b=>b.lastOpenedAt===b.firstOpenedAt));
  assert.equal(f.calls.filter(c=>c.op==='push').length,1);
});
test('offline reads and independent metadata edits converge by maximum within the same enrollment',async()=>{
  const f=fixture(),pdf=book('https://example.test/read.pdf',{shelfId:'reading',lastReadAt:100});
  const a=f.device({...base(),books:[pdf]}),b=f.device();
  await a.sync({consent:true});await b.sync();
  a.data.books[0].lastReadAt=300;
  Object.assign(b.data.books[0],{lastReadAt:200,title:'Renamed'});
  await b.sync();await a.sync();await b.sync();
  for(const d of [a,b]){
    assert.equal(d.data.books[0].title,'Renamed');
    assert.equal(d.data.books[0].lastReadAt,300);
  }
  // An old local writer dropped the field. Restore the confirmed value without a push.
  delete b.data.books[0].lastReadAt;
  f.calls.length=0;await b.sync();
  assert.equal(b.data.books[0].lastReadAt,300);
  assert.ok(!f.calls.some(c=>c.op==='push'));
});
test('a lost read response and a later read do not reuse one mutation or roll back time',async()=>{
  const f=fixture(),a=f.device({...base(),books:[book('https://example.test/retry.pdf',{shelfId:'reading'})]});
  await a.sync({consent:true});await a.sync();
  const offline=(op,body)=>{if(op==='push')throw Error('offline');return f.request('a',op,body);};
  a.data.books[0].lastReadAt=100;
  await assert.rejects(a.sync({request:offline}),/offline/);
  const pending=()=>Object.values(a.data[LIBRARY_KEY].pending)[0];
  const first=pending().mutation_id;
  await assert.rejects(a.sync({request:offline}),/offline/);
  assert.equal(pending().mutation_id,first);
  a.data.books[0].lastReadAt=200;f.lose();
  await assert.rejects(a.sync(),/response lost/);
  assert.notEqual(pending().mutation_id,first);
  a.data.books[0].lastReadAt=300;
  await a.sync();await a.sync();
  assert.equal(a.data.books[0].lastReadAt,300);
  assert.equal([...f.accounts.get('a').rows.values()][0].last_read_at,300);
  assert.deepEqual(a.data[LIBRARY_KEY].pending,{});
});
test('an unseen tombstone and re-enrollment discard stale reading times even from an offline peer',async()=>{
  const f=fixture(),pdf=book('https://example.test/again.pdf',{shelfId:'reading',lastReadAt:100});
  const a=f.device({...base(),books:[pdf]}),b=f.device();
  await a.sync({consent:true});await b.sync();
  Object.assign(b.data.books[0],{lastReadAt:900,readSeconds:90,progress:{page:44,operationAt:900}});
  await a.remove(pdf.id,200);await a.sync();
  assert.ok(!('last_read_at' in f.calls.at(-1).body.changes[0]));
  a.data.books.push(book(pdf.url,{shelfId:'reading',firstOpenedAt:300,lastOpenedAt:300}));
  await a.sync();await b.sync();
  assert.equal(b.data.books[0].firstOpenedAt,300);
  assert.equal(b.data.books[0].lastReadAt,undefined);
  assert.equal(b.data.books[0].progress,undefined);
  assert.equal(b.data.books[0].readSeconds,0);
  assert.equal(getReadingStatus(b.data.books[0]),'unread');
  const [remote]=f.accounts.get('a').rows.values();
  assert.equal(remote.last_read_at,undefined);
  assert.equal(remote.payload.reading_status,'unread');
});
test('invalid reading timestamps on records, tombstones or categories abort the complete pull page',async()=>{
  const f=fixture(),a=f.device({books:[book('https://example.test/check.pdf')],shelves:[...base().shelves,category]});
  await a.sync({consent:true});
  const [shelf,row]=f.accounts.get('a').rows.values();
  for(const [target,time] of [[row,0],[row,-1],[row,2.5],[row,null],[row,'10'],[row,2**53],[shelf,10],[{...row,payload:null},10]]){
    const b=f.device();
    await assert.rejects(b.sync({request:async()=>({records:[{...target,last_read_at:time}],has_more:false,next_cursor:target.sequence})}),/Invalid library/);
    assert.equal(b.data[LIBRARY_KEY],undefined);
    assert.equal(b.data.books.length,0);
  }
});
test('an applied mutation must acknowledge the sent time and can return a greater maximum',async()=>{
  const f=fixture(),a=f.device({...base(),books:[book('https://example.test/ack.pdf',{shelfId:'reading',lastReadAt:100})]});
  const reply=async(op,body)=>{
    const response=await f.request('a',op,body);
    if(op==='push')response.results[0].record.last_read_at=50;
    return response;
  };
  await assert.rejects(a.sync({consent:true,request:reply}),/Invalid library write response/);
  assert.equal(Object.values(a.data[LIBRARY_KEY].pending)[0].last_read_at,100);
  await a.sync();
  const row=[...f.accounts.get('a').rows.values()][0];
  row.last_read_at=300; // A merged value unknown to this client at push time.
  a.data.books[0].title='Updated';
  await a.sync();
  assert.equal(a.data.books[0].lastReadAt,300);
  f.calls.length=0;await a.sync();
  assert.ok(!f.calls.some(c=>c.op==='push'));
});
test('consent once per account, fresh empty installation restores complete paginated catalog including local source URLs',async()=>{
  const f=fixture(),pdf=book('https://example.test/a.pdf'),web=book('https://example.test/article',{kind:'web'}),local=book('file:///private/secret.pdf',{type:'local'});
  const a=f.device({books:[pdf,web,local,...Array.from({length:23},(_,i)=>book('https://example.test/'+i+'.pdf'))],shelves:[...base().shelves,category]});
  assert.equal((await a.sync()).consentRequired,true);
  assert.ok(!f.calls.some(c=>c.op==='push'));
  await a.sync({consent:true});
  const b=f.device();
  await b.sync();
  assert.equal(b.data.books.length,26);
  assert.equal(b.data.shelves.find(c=>c.id===category.id).name,'Books');
  assert.equal(b.data.books.find(b=>b.type==='local').url,local.url);
  assert.equal(b.data.books.find(b=>b.type==='local').cloudLocalId,local.id);
  assert.ok(JSON.stringify(f.calls).includes('file:///private/secret.pdf'));
  assert.ok(f.calls.filter(c=>c.op==='list').length>=3);
  const pushes=f.calls.filter(c=>c.op==='push').length;
  await b.sync();assert.equal(f.calls.filter(c=>c.op==='push').length,pushes);
});
test('rename, status, category and delete converge; empty local storage without delete intent restores, not tombstones',async()=>{
  const f=fixture(),pdf=book('https://example.test/a.pdf'),a=f.device({books:[pdf],shelves:[...base().shelves,category]}),b=f.device();
  await a.sync({consent:true});await b.sync();
  a.data.books[0].title='Renamed';a.data.books[0].readingStatus='finished';a.data.shelves[1].name='Renamed category';
  await a.sync();await b.sync();
  assert.equal(b.data.books[0].title,'Renamed');assert.equal(b.data.books[0].readingStatus,'finished');assert.equal(b.data.shelves[1].name,'Renamed category');
  b.data.books=[];await b.sync();assert.equal(b.data.books.length,1);
  await a.remove(pdf.id);await a.sync();await b.sync();assert.equal(b.data.books.length,0);
  assert.ok([...f.accounts.get('a').rows.values()].some(r=>r.payload===null));
  const c=f.device();await c.sync();assert.equal(c.data.books.length,0);
});
test('offline retry and lost response do not duplicate; remote revision wins competing local edits; account/mode isolation',async()=>{
  const f=fixture(),pdf=book('https://example.test/a.pdf'),a=f.device({books:[pdf],shelves:base().shelves}),b=f.device();
  await a.sync({consent:true});await b.sync();
  a.data.books[0].title='Offline edit';f.setFail(true);
  await assert.rejects(a.sync());f.setFail(false);f.lose();
  await assert.rejects(a.sync());await a.sync();await b.sync();
  assert.equal(b.data.books[0].title,'Offline edit');
  a.data.books[0].title='A';b.data.books[0].title='B';await a.sync();await b.sync();assert.equal(b.data.books[0].title,'A');
  const count=f.calls.length;
  await a.sync({mode:'off'});assert.equal(f.calls.length,count);
  await a.sync({userId:'b'});assert.equal(f.calls.length,count);
  assert.equal(a.data[LIBRARY_KEY].userId,'a');
});
test('remote apply preserves local IDs, Reader progress and linked paths; delete journal survives failed request',async()=>{
  const f=fixture(),pdf=book('https://example.test/a.pdf',{progress:{version:2,page:12,updatedAt:5}}),a=f.device({books:[pdf],shelves:base().shelves});
  await a.sync({consent:true});const other={...pdf,id:crypto.randomUUID(),progress:{version:2,page:99,updatedAt:6}},b=f.device({books:[other],shelves:base().shelves});
  await b.sync();assert.equal(b.data.books[0].id,other.id);assert.equal(b.data.books[0].progress.page,99);
  await a.remove(pdf.id);f.setFail(true);await assert.rejects(a.sync());f.setFail(false);
  await a.sync();await b.sync();assert.equal(b.data.books.length,0);
});

test('restored local source paths and existing device associations do not overwrite the source',async()=>{
  const f=fixture(),local=book('file:///a/private.pdf',{type:'local'}),a=f.device({books:[local],shelves:base().shelves}),b=f.device();
  await a.sync({consent:true});await b.sync();
  const placeholder=b.data.books[0];
  assert.equal(placeholder.url,local.url);assert.equal(placeholder.cloudLocalId,local.id);assert.equal(placeholder.progress,undefined);
  // A preexisting device-specific association from an earlier installation.
  b.data.books=[{...placeholder,url:'file:///b/private.pdf'}];
  await b.sync();await a.sync();
  assert.equal(a.data.books[0].url,'file:///a/private.pdf');assert.equal(b.data.books[0].url,'file:///b/private.pdf');
  assert.ok(!JSON.stringify(f.calls).includes('file:///b/private.pdf'));
  assert.equal([...f.accounts.get('a').rows.values()].find(r=>r.payload?.source==='local_pdf').payload.url,local.url);
});
test('delete after ambiguous first upload is propagated; paused deletion waits for resume',async()=>{
  const f=fixture(),pdf=book('https://example.test/delete.pdf'),a=f.device({books:[pdf],shelves:base().shelves});
  f.lose();await assert.rejects(a.sync({consent:true}));await a.remove(pdf.id);await a.sync();
  const b=f.device();await b.sync();assert.equal(b.data.books.length,0);
  a.data.books.push(book('https://example.test/off.pdf'));await a.sync();await a.sync({mode:'off'});
  const count=f.calls.length;
  await a.remove(a.data.books[0].id);await a.sync({mode:'off'});
  assert.equal(a.data.books.length,0);assert.equal(f.calls.length,count);
  await b.sync();assert.equal(b.data.books.length,1);
  await a.sync();await b.sync();assert.equal(b.data.books.length,0);
});

test('category deletion propagates and moves dependent records to Uncategorized',async()=>{
  const f=fixture(),pdf=book('https://example.test/categorized.pdf'),a=f.device({books:[pdf],shelves:[...base().shelves,category]}),b=f.device();
  await a.sync({consent:true});await b.sync();
  const patch=await a.client.deletionPatch({shelves:[category]});
  Object.assign(a.data,patch,{shelves:base().shelves,books:a.data.books.map(b=>({...b,shelfId:'reading'}))});
  await a.sync();await b.sync();
  assert.equal(b.data.shelves.length,1);assert.equal(b.data.books[0].shelfId,'reading');
});
test('credential changes during a pull prevent any local catalog writes or uploads',async()=>{
  const f=fixture(),a=f.device({books:[book('https://example.test/a.pdf')],shelves:base().shelves}),b=f.device();
  await a.sync({consent:true});
  let active=true;
  await assert.rejects(b.sync({active:async()=>active,request:async(op,body)=>{
    const row=[...f.accounts.get('a').rows.values()][0];
    assert.equal(op,'list');active=false;return {records:[row],next_cursor:row.sequence,has_more:false};
  }}));
  assert.equal(b.data.books.length,0);assert.equal(b.data[LIBRARY_KEY],undefined);
});

test('remote reset while offline does not strand existing local PDFs behind an invalid cursor',async()=>{
  const f=fixture(),local=[book('file:///private/a.pdf',{type:'local',progress:{version:2,page:12,updatedAt:5}}),book('file:///private/b.pdf',{type:'local',progress:{version:2,page:42,updatedAt:6}})];
  const a=f.device({books:local,shelves:[...base().shelves,category]});
  await a.sync({consent:true,settingsUpdatedAt:1});
  await a.sync({settingsUpdatedAt:1}); // advance persisted cursor
  assert.ok(a.data[LIBRARY_KEY].cursor>0);
  const before=structuredClone(a.data.books);
  f.accounts.set('a',{consent:true,seq:0,rows:new Map()});
  await a.sync({settingsUpdatedAt:2});
  assert.deepEqual(a.data.books.map(b=>[b.id,b.url,b.progress]),before.map(b=>[b.id,b.url,b.progress]));
  const rows=[...f.accounts.get('a').rows.values()].filter(r=>r.payload?.source==='local_pdf');
  assert.equal(rows.length,2);
  assert.deepEqual(rows.map(r=>r.payload.url).sort(),local.map(b=>b.url).sort());
  await a.sync({settingsUpdatedAt:2});
  assert.equal(a.data.books.length,2);
});

test('clear retaining consent and cursor retries only edited rows and settles absent deletes',async()=>{
  const f=fixture(),books=Array.from({length:23},(_,i)=>book('https://example.test/clear-'+i+'.pdf',{shelfId:'reading'}));
  const a=f.device({books,shelves:base().shelves});
  await a.sync({consent:true});await a.sync();
  const server=f.accounts.get('a'),cursor=a.data[LIBRARY_KEY].cursor;
  await a.sync({mode:'off'});
  server.rows.clear(); // Console clear keeps the monotonic sequence and consent.
  for(const b of a.data.books.slice(0,21)){b.title='Edited';b.libraryFieldTimes={title:200};}
  await a.remove(books[21].id,300);
  const added=book('https://example.test/new.pdf',{shelfId:'reading'});
  a.data.books.push(added);
  f.calls.length=0;
  await a.sync();
  const batches=f.calls.filter(c=>c.op==='push').map(c=>c.body.changes);
  assert.ok(batches.every(batch=>batch.length<=20));
  const changes=batches.flat(),retries=changes.filter(c=>c.base_revision===0&&c.payload?.title==='Edited');
  assert.equal(retries.length,21);
  for(const retry of retries){
    assert.notEqual(retry.mutation_id,changes.find(c=>c.key===retry.key&&c.base_revision===1).mutation_id);
    assert.deepEqual(retry.field_times,{title:200});
  }
  assert.equal(changes.filter(c=>c.payload===null).length,1);
  assert.equal(changes.filter(c=>c.payload?.url===added.url).length,1);
  assert.equal(server.rows.size,22);
  assert.ok(!changes.some(c=>c.payload?.url===books[22].url));
  assert.equal(a.data[LIBRARY_KEY].cursor,cursor);
  assert.deepEqual(a.data[LIBRARY_KEY].pending,{});
  assert.deepEqual(a.data[LIBRARY_KEY].deletes,{});
  f.calls.length=0;
  await a.sync();
  assert.equal(a.data.books.length,23);
  assert.ok(!f.calls.some(c=>c.op==='push'));
});

test('a restarted peer consumes a recreated row even when its revision is lower or reused',async()=>{
  for(const oldRevision of [1,2]){
    const f=fixture(),books=['changed','unchanged'].map(name=>book('https://example.test/'+name+'.pdf',{shelfId:'reading'}));
    const a=f.device({books,shelves:base().shelves}),b=f.device();
    await a.sync({consent:true});
    if(oldRevision===2){a.data.books[0].title='Before clear';await a.sync();}
    await b.sync();
    const server=f.accounts.get('a'),old=[...server.rows.values()][0];
    const id=b.data.books.find(b=>b.url===old.payload.url).id;
    assert.equal(old.revision,oldRevision);
    server.rows.clear();
    a.data.books[0].title='Recreated';
    await assert.rejects(a.sync({request:(op,body)=>{
      if(op==='push'&&body.changes[0].base_revision===0)f.lose();
      return f.request('a',op,body);
    }}),/response lost/);
    const current=server.rows.get(old.key);
    assert.equal(current.revision,1);assert.ok(current.sequence>old.sequence);
    assert.notEqual(current.mutation_id,old.mutation_id);
    const writer=f.device(a.data),peer=f.device(b.data);
    f.calls.length=0;
    await writer.sync();await peer.sync();await peer.sync();
    assert.equal(peer.data.books.find(b=>b.id===id).title,'Recreated');
    assert.equal(peer.data.books.length,2);
    assert.deepEqual(writer.data[LIBRARY_KEY].pending,{});
    assert.equal(peer.data[LIBRARY_KEY].known[old.key].mutation_id,current.mutation_id);
    assert.ok(!f.calls.some(c=>c.op==='push'));assert.equal(server.rows.size,1);
  }
});

test('a recreated row merges a newer offline field without overwriting independent changes',async()=>{
  const f=fixture(),pdf=book('https://example.test/edit.pdf',{shelfId:'reading',libraryFieldTimes:{title:100,reading_status:100}});
  const a=f.device({books:[pdf],shelves:base().shelves}),b=f.device();
  await a.sync({consent:true});a.data.books[0].title='Original';await a.sync();await b.sync();
  f.accounts.get('a').rows.clear();
  Object.assign(a.data.books[0],{title:'Remote',readingStatus:'finished',libraryFieldTimes:{title:200,reading_status:300}});
  Object.assign(b.data.books[0],{title:'Local',libraryFieldTimes:{title:400,reading_status:100}});
  await a.sync();
  f.calls.length=0;
  await b.sync();await a.sync();
  assert.deepEqual(f.calls.filter(c=>c.op==='push').map(c=>c.body.changes[0].base_revision),[1]);
  for(const device of [a,b]){
    assert.equal(device.data.books[0].title,'Local');
    assert.equal(device.data.books[0].readingStatus,'finished');
    assert.deepEqual(device.data.books[0].libraryFieldTimes,{title:400,reading_status:300});
  }
});

test('a stale pull cannot undo a newer acknowledged creation with a lower revision',async()=>{
  const f=fixture(),a=f.device({books:[book('https://example.test/stale.pdf',{shelfId:'reading'})],shelves:base().shelves});
  await a.sync({consent:true});a.data.books[0].title='Old';await a.sync();
  const server=f.accounts.get('a'),old=[...server.rows.values()][0];
  server.rows.clear();a.data.books[0].title='New';await a.sync();
  assert.ok(old.sequence>a.data[LIBRARY_KEY].cursor);
  f.calls.length=0;
  await a.sync({request:(op,body)=>op==='list'?{records:[old],next_cursor:old.sequence,has_more:false}:f.request('a',op,body)});
  assert.equal(a.data.books[0].title,'New');
  assert.equal(a.data[LIBRARY_KEY].known[old.key].sequence,server.rows.get(old.key).sequence);
  assert.ok(!f.calls.some(c=>c.op==='push'));
});

test('a real tombstone racing a post-clear retry wins over a stale edit',async()=>{
  const f=fixture(),pdf=book('https://example.test/delete.pdf',{shelfId:'reading'});
  const a=f.device({books:[pdf],shelves:base().shelves});
  await a.sync({consent:true});await a.sync();
  const server=f.accounts.get('a');
  server.rows.clear();
  a.data.books[0].title='Edited';
  let pushes=0;
  await a.sync({request:async(op,body)=>{
    if(op==='push'&&++pushes===2){
      const key=body.changes[0].key;
      server.rows.set(key,{key,payload:null,deleted_at:300,revision:2,sequence:++server.seq,mutation_id:crypto.randomUUID(),updated_at:300});
    }
    return f.request('a',op,body);
  }});
  assert.equal(pushes,2);assert.equal(a.data.books.length,0);
  assert.deepEqual(a.data[LIBRARY_KEY].pending,{});
});

test('absent conflicts cannot retry a create indefinitely or bypass account checks',async()=>{
  for(const scenario of ['missing','invalid','switch']){
    const f=fixture(),pdf=book('https://example.test/clear.pdf',{shelfId:'reading'});
    const a=f.device({books:[pdf],shelves:base().shelves});
    await a.sync({consent:true});await a.sync();
    a.data.books[0].title='Edited';
    let active=true,pushes=0;
    await assert.rejects(a.sync({active:async()=>active,request:async(op,body)=>{
      if(op!=='push')return f.request('a',op,body);
      if(++pushes>2)throw Error('unbounded retry');
      if(scenario==='switch')active=false;
      return {results:[{key:body.changes[0].key,status:'conflict',...(scenario==='invalid'?{}:{record:null})}]};
    }}),scenario==='switch'?/Account changed/:/Missing cloud library record/);
    assert.equal(pushes,scenario==='missing'?2:1);
    assert.equal(a.data.books[0].title,'Edited');
  }
});

test('legacy cloud local record with null URL is backfilled without changing identity',async()=>{
  const f=fixture(),local=book('file:///private/legacy.pdf',{type:'local'}),a=f.device({books:[local],shelves:base().shelves});
  await a.sync({consent:true});await a.sync();
  const server=f.accounts.get('a'),row=[...server.rows.values()][0];
  row.payload.url=null;row.revision++;row.sequence=++server.seq;row.mutation_id=crypto.randomUUID();
  const b=f.device();await b.sync();
  assert.equal(b.data.books[0].url,'');
  await a.sync();await b.sync();
  assert.equal(b.data.books[0].url,local.url);
  assert.equal(b.data.books[0].cloudLocalId,local.id);
  assert.equal(server.rows.size,1);
});

test('pull preserves local rename against an unrelated remote reading-status update',async()=>{
  const f=fixture(),a=f.device({books:[book('https://example.test/rename.pdf')],shelves:base().shelves}),b=f.device();
  await a.sync({consent:true});await b.sync();
  a.data.books[0].readingStatus='finished';await a.sync();
  b.data.books[0].title='Renamed locally';await b.sync();await a.sync();
  for(const d of [a,b]){
    assert.equal(d.data.books[0].title,'Renamed locally');
    assert.equal(d.data.books[0].readingStatus,'finished');
  }
});
test('CAS conflict preserves independent local rename for retry against the new revision',async()=>{
  const f=fixture(),a=f.device({books:[book('https://example.test/cas.pdf')],shelves:base().shelves}),b=f.device();
  await a.sync({consent:true});await b.sync();
  b.data.books[0].title='Renamed during CAS';
  let raced=false;
  await b.sync({request:async(op,body)=>{
    if(op==='push'&&!raced){raced=true;a.data.books[0].readingStatus='finished';await a.sync();}
    return f.request('a',op,body);
  }});
  assert.equal(raced,true);assert.equal(b.data.books[0].title,'Renamed during CAS');
  await b.sync();await a.sync();
  for(const d of [a,b]){
    assert.equal(d.data.books[0].title,'Renamed during CAS');
    assert.equal(d.data.books[0].readingStatus,'finished');
  }
});

test('PDF metadata is restored on a fresh profile and advances independently of catalog revision',async()=>{
  const f=fixture(),pdf=book('https://example.test/metadata.pdf'),a=f.device({books:[pdf],shelves:base().shelves});
  await a.sync({consent:true});
  const server=f.accounts.get('a'),row=[...server.rows.values()][0];
  row.pdf_metadata={page_count:300,cover_id:crypto.randomUUID()};row.sequence=++server.seq;
  const b=f.device();await b.sync();
  assert.deepEqual(b.data.books[0].pdfMetadata,{url:pdf.url,pageCount:300});
  assert.equal(b.data.books[0].cloudPdfMetadata.coverId,row.pdf_metadata.cover_id);
  row.pdf_metadata={page_count:300,cover_id:crypto.randomUUID()};row.sequence=++server.seq;
  await b.sync();
  assert.equal(b.data.books[0].cloudPdfMetadata.coverId,row.pdf_metadata.cover_id);
  assert.equal(server.rows.size,1);
  assert.equal(row.revision,1);
});

test('a metadata-only sequence advance cannot override an unsent title edit',async()=>{
  const f=fixture(),pdf=book('https://example.test/metadata-rename.pdf',{shelfId:'reading',libraryFieldTimes:{title:100}});
  const a=f.device({books:[pdf],shelves:base().shelves});
  await a.sync({consent:true});await a.sync();
  const server=f.accounts.get('a'),row=[...server.rows.values()][0];
  row.pdf_metadata={page_count:100,cover_id:crypto.randomUUID()};row.sequence=++server.seq;
  a.data.books[0].title='Local edit'; // The local timestamp ties the previous operation.
  await a.sync();
  assert.equal(a.data.books[0].cloudPdfMetadata.coverId,row.pdf_metadata.cover_id);
  assert.equal(server.rows.get(row.key).payload.title,'Local edit');
});

test('newer same-field offline edits win, independent fields retain their own times',async()=>{
  const f=fixture(),pdf=book('https://example.test/field-times.pdf',{libraryFieldTimes:{title:100,category_id:100,reading_status:100}});
  const a=f.device({books:[pdf],shelves:[...base().shelves,{...category,libraryFieldTimes:{name:100}}]}),b=f.device();
  await a.sync({consent:true});await b.sync();
  assert.deepEqual(b.data.books[0].libraryFieldTimes,pdf.libraryFieldTimes);
  Object.assign(a.data.books[0],{title:'Older title',readingStatus:'finished',libraryFieldTimes:{title:200,category_id:100,reading_status:400}});
  Object.assign(b.data.books[0],{title:'Later title',shelfId:'reading',libraryFieldTimes:{title:300,category_id:500,reading_status:100}});
  a.data.shelves[1].name='Older category';a.data.shelves[1].libraryFieldTimes={name:200};
  b.data.shelves[1].name='Later category';b.data.shelves[1].libraryFieldTimes={name:300};
  await a.sync();await b.sync();await a.sync();
  for(const d of [a,b]){
    assert.equal(d.data.books[0].title,'Later title');
    assert.equal(d.data.books[0].readingStatus,'finished');
    assert.equal(d.data.books[0].shelfId,'reading');
    assert.deepEqual(d.data.books[0].libraryFieldTimes,{title:300,category_id:500,reading_status:400});
    assert.equal(d.data.shelves[1].name,'Later category');
  }
  const n=f.calls.filter(c=>c.op==='push').length;
  await a.sync();await b.sync();assert.equal(f.calls.filter(c=>c.op==='push').length,n);
});

test('same-value later edit and CAS conflict preserve actual operation time across lost response',async()=>{
  const f=fixture(),pdf=book('https://example.test/field-race.pdf',{libraryFieldTimes:{title:100}}),a=f.device({books:[pdf],shelves:base().shelves}),b=f.device();
  await a.sync({consent:true});await b.sync();
  a.data.books[0].title='Earlier';a.data.books[0].libraryFieldTimes={title:200};
  b.data.books[0].title='Book';b.data.books[0].libraryFieldTimes={title:300};
  let raced=false;
  await b.sync({request:async(op,body)=>{
    if(op==='push'&&!raced){raced=true;await a.sync();}
    return f.request('a',op,body);
  }});
  assert.equal(raced,true);assert.equal(b.data.books[0].title,'Book');
  f.lose();await assert.rejects(b.sync(),/response lost/);
  b.data.books[0].title='Newest';b.data.books[0].libraryFieldTimes={title:400};
  await b.sync();await a.sync();
  assert.equal(a.data.books[0].title,'Newest');
  assert.equal(a.data.books[0].libraryFieldTimes.title,400);
});


test('offline delete survives competing edit, expired credential and unrelated settings revision',async()=>{
  const f=fixture(),pdf=book('https://example.test/delete-offline.pdf'),a=f.device({books:[pdf],shelves:base().shelves}),b=f.device();
  await a.sync({consent:true,settingsUpdatedAt:1});await b.sync();
  a.data[ACCOUNT_KEY].expiresAt=1;
  await a.remove(pdf.id,300);
  assert.equal(Object.values(a.data[LIBRARY_KEY].deletes)[0].deleted_at,300);
  f.setFail(true);await assert.rejects(a.sync({settingsUpdatedAt:2}),/offline/);f.setFail(false);
  b.data.books[0].title='Edited while offline';b.data.books[0].libraryFieldTimes={title:250};await b.sync();
  // Recreate the client from its persisted state, as after worker restart.
  const restarted=f.device(a.data);
  await restarted.sync({settingsUpdatedAt:2});await b.sync();
  assert.equal(restarted.data.books.length,0);assert.equal(b.data.books.length,0);
  const row=[...f.accounts.get('a').rows.values()][0];
  assert.equal(row.payload,null);assert.equal(row.deleted_at,300);
  assert.deepEqual(restarted.data[LIBRARY_KEY].deletes,{});
});

test('delete CAS conflict retains durable intent, rebase and lost acknowledgement',async()=>{
  const f=fixture(),pdf=book('https://example.test/delete-race.pdf'),a=f.device({books:[pdf],shelves:base().shelves}),b=f.device();
  await a.sync({consent:true});await b.sync();
  await a.remove(pdf.id,300);
  let raced=false;
  await a.sync({request:async(op,body)=>{
    if(op==='push'&&!raced){raced=true;b.data.books[0].title='Racing title';await b.sync();}
    return f.request('a',op,body);
  }});
  assert.ok(raced);assert.equal(a.data.books.length,0);
  assert.equal(Object.values(a.data[LIBRARY_KEY].deletes)[0].deleted_at,300);
  f.lose();await assert.rejects(a.sync(),/response lost/);
  const restarted=f.device(a.data);await restarted.sync();await b.sync();
  assert.equal(b.data.books.length,0);assert.deepEqual(restarted.data[LIBRARY_KEY].deletes,{});
  assert.equal([...f.accounts.get('a').rows.values()][0].deleted_at,300);
});

test('timed tombstone discards stale edits, accepts only later explicit enrollment',async()=>{
  const f=fixture(),pdf=book('https://example.test/readd.pdf'),a=f.device({books:[pdf],shelves:base().shelves}),b=f.device();
  await a.sync({consent:true});await b.sync();
  await a.remove(pdf.id,300);await a.sync();
  b.data.books[0].title='Stale edit';b.data.books[0].libraryFieldTimes={title:400};
  await b.sync();assert.equal(b.data.books.length,0);
  // Even a stale local snapshot restored after seeing the tombstone is not an add.
  b.data.books.push({...pdf,firstOpenedAt:300});await b.sync();
  assert.equal(b.data.books.length,0);
  const readded=book(pdf.url,{firstOpenedAt:500,title:'Explicit re-add'});
  b.data.books.push(readded);await b.sync();await a.sync();
  assert.equal(b.data.books[0].id,readded.id);assert.equal(a.data.books[0].title,readded.title);
  assert.equal(a.data.books[0].firstOpenedAt,500);
});

test('lost deletion response cannot erase a subsequent enrollment; delayed old delete cannot remove a later enrollment',async()=>{
  const f=fixture(),pdf=book('https://example.test/readd-race.pdf'),a=f.device({books:[pdf],shelves:base().shelves}),b=f.device();
  await a.sync({consent:true});await b.sync();
  await b.remove(b.data.books[0].id,200);
  await a.remove(pdf.id,300);f.lose();await assert.rejects(a.sync(),/response lost/);
  const readded=book(pdf.url,{firstOpenedAt:400,title:'New enrollment'});
  a.data.books.push(readded);await a.sync();
  assert.equal(a.data.books[0].id,readded.id);
  await b.sync();assert.equal(b.data.books[0].title,readded.title);
  assert.deepEqual(b.data[LIBRARY_KEY].deletes,{});
});

test('a later deletion of the same record advances the existing tombstone fence',async()=>{
  const f=fixture(),pdf=book('https://example.test/delete-fence.pdf'),a=f.device({books:[pdf],shelves:base().shelves}),b=f.device();
  await a.sync({consent:true});await b.sync();
  await a.remove(pdf.id,200);await b.remove(b.data.books[0].id,400);
  await a.sync();await b.sync();
  assert.equal([...f.accounts.get('a').rows.values()][0].deleted_at,400);
  const stale=f.device({books:[book(pdf.url,{firstOpenedAt:300})],shelves:base().shelves});
  await stale.sync();assert.equal(stale.data.books.length,0);
});

test('an offline category delete survives remote rename and retains the member record',async()=>{
  const f=fixture(),pdf=book('https://example.test/category-race.pdf'),a=f.device({books:[pdf],shelves:[...base().shelves,category]}),b=f.device();
  await a.sync({consent:true});await b.sync();
  const patch=await a.client.deletionPatch({shelves:[category],now:300});
  Object.assign(a.data,patch,{shelves:base().shelves,books:a.data.books.map(x=>({...x,shelfId:'reading',libraryFieldTimes:{category_id:300}}))});
  b.data.shelves[1].name='Remote rename';await b.sync();
  await a.sync();await b.sync();
  for(const d of [a,b]){assert.equal(d.data.shelves.length,1);assert.equal(d.data.books.length,1);assert.equal(d.data.books[0].shelfId,'reading');}
});

test('re-enrollment survives a failed push followed by an edit to the older incarnation',async()=>{
  const f=fixture(),pdf=book('https://example.test/readd-uncommitted.pdf'),a=f.device({books:[pdf],shelves:base().shelves}),b=f.device();
  await a.sync({consent:true});await b.sync();
  await a.remove(pdf.id,200);
  const added=book(pdf.url,{firstOpenedAt:300,title:'New enrollment'});
  a.data.books.push(added);
  await assert.rejects(a.sync({request:async(op,body)=>{
    if(op==='push')throw Error('offline');
    return f.request('a',op,body);
  }}),/offline/);
  b.data.books[0].title='Old incarnation edit';b.data.books[0].libraryFieldTimes={title:400};await b.sync();
  await a.sync();await b.sync();
  assert.equal(a.data.books[0].id,added.id);
  assert.equal(b.data.books[0].title,added.title);
  assert.equal(b.data.books[0].firstOpenedAt,300);
});

test('concurrent re-enrollments after an observed tombstone retain the later enrollment',async()=>{
  const f=fixture(),pdf=book('https://example.test/readd-both.pdf'),a=f.device({books:[pdf],shelves:base().shelves}),b=f.device();
  await a.sync({consent:true});await b.sync();
  await a.remove(pdf.id,200);await a.sync();await b.sync();
  a.data.books.push(book(pdf.url,{firstOpenedAt:300,title:'Earlier enrollment',libraryFieldTimes:{title:300}}));
  const added=book(pdf.url,{firstOpenedAt:400,title:'Later enrollment',libraryFieldTimes:{title:400}});
  b.data.books.push(added);
  await a.sync();await b.sync();await a.sync();
  assert.equal(b.data.books[0].id,added.id);
  for(const d of [a,b]){
    assert.equal(d.data.books[0].title,added.title);assert.equal(d.data.books[0].firstOpenedAt,400);
  }
});


test('quota rejection preserves offline additions and retries the same durable mutation',async()=>{
  const f=fixture(),a=f.device();
  await a.sync({consent:true});
  const added=book('https://example.test/quota.pdf',{title:'Keep local',shelfId:'reading',firstOpenedAt:100});
  a.data.books.push(added);
  f.setQuota(true);
  await assert.rejects(a.sync(),e=>e.code==='record_quota_exceeded');
  assert.equal(a.data.books[0].id,added.id);
  const pending=Object.values(a.data[LIBRARY_KEY].pending)[0];
  assert.equal(pending.payload.title,added.title);
  const rejected=Object.values(a.data[LIBRARY_KEY].quotaRejected);
  assert.equal(rejected[0].bookId,added.id);assert.equal(rejected[0].mutationId,pending.mutation_id);
  f.setQuota(false);
  const restarted=f.device(a.data);
  await restarted.sync();
  const b=f.device();await b.sync();
  assert.equal(b.data.books[0].url,added.url);
  const row=[...f.accounts.get('a').rows.values()][0];
  assert.equal(row.mutation_id,pending.mutation_id);
  assert.deepEqual(restarted.data[LIBRARY_KEY].pending,{});
  assert.deepEqual(restarted.data[LIBRARY_KEY].quotaRejected||{},{});
});


test('pause preserves ambiguous writes and deletes, resume reconciles later local operations',async()=>{
  const f=fixture(),pdf=book('https://example.test/pause.pdf'),other=book('https://example.test/keep.pdf');
  const a=f.device({books:[pdf,other],shelves:base().shelves}),b=f.device();
  await a.sync({consent:true});await b.sync();
  a.data.books.find(b=>b.id===other.id).title='Before pause';
  f.lose();await assert.rejects(a.sync(),/response lost/);
  await a.remove(pdf.id,300);
  const saved=clone(a.data[LIBRARY_KEY]);
  const calls=f.calls.length;
  await a.sync({mode:'off',settingsUpdatedAt:2});
  assert.deepEqual(a.data[LIBRARY_KEY].pending,saved.pending);
  assert.deepEqual(a.data[LIBRARY_KEY].deletes,saved.deletes);
  assert.deepEqual(a.data[LIBRARY_KEY].known,saved.known);
  a.data.books[0].title='While paused';a.data.books[0].libraryFieldTimes={title:400};
  await a.sync({mode:'off',settingsUpdatedAt:3});
  assert.equal(f.calls.length,calls);
  const restarted=f.device(a.data);
  await restarted.sync({settingsUpdatedAt:4});await b.sync();
  assert.equal(b.data.books.length,1);assert.equal(b.data.books[0].title,'While paused');
  assert.deepEqual(restarted.data[LIBRARY_KEY].pending,{});
  assert.deepEqual(restarted.data[LIBRARY_KEY].quotaRejected||{},{});
  assert.deepEqual(restarted.data[LIBRARY_KEY].deletes,{});
});

test('never-consented Off library cannot journal a cloud deletion',async()=>{
  const f=fixture(),pdf=book('https://example.test/private.pdf');
  const a=f.device({books:[pdf],shelves:base().shelves});
  await a.sync({mode:'off'});await a.remove(pdf.id,300);
  assert.equal(a.data[LIBRARY_KEY],undefined);assert.equal(f.calls.length,0);
});


test('pause resumes an uncommitted catalog write using its original mutation identity',async()=>{
  const f=fixture(),a=f.device();
  await a.sync({consent:true});
  a.data.books.push(book('https://example.test/pause-pending.pdf',{shelfId:'reading'}));
  await assert.rejects(a.sync({request:async(op,body)=>{
    if(op==='push')throw Error('offline before commit');
    return f.request('a',op,body);
  }}),/offline before commit/);
  const saved=Object.values(a.data[LIBRARY_KEY].pending)[0];
  await a.sync({mode:'off'});
  assert.deepEqual(Object.values(a.data[LIBRARY_KEY].pending),[saved]);
  const restarted=f.device(a.data);
  await restarted.sync();
  assert.equal([...f.accounts.get('a').rows.values()][0].mutation_id,saved.mutation_id);
});

test('quota leaves only rejected additions pending and commits other changes in the batch',async()=>{
 const f=fixture(),existing=book('https://example.test/existing.pdf'),a=f.device({books:[existing],shelves:[...base().shelves,category]});
 await a.sync({consent:true});const added=book('https://example.test/new.pdf');
 a.data.books=[added,{...a.data.books[0],title:'Updated existing'}];f.setQuota(true);
 await assert.rejects(a.sync(),e=>e.code==='record_quota_exceeded');
 assert.deepEqual(Object.values(a.data[LIBRARY_KEY].pending).map(c=>c.payload.url),[added.url]);
 assert.equal([...f.accounts.get('a').rows.values()].find(r=>r.payload?.url===existing.url).payload.title,'Updated existing');
 assert.equal(a.data.books.length,2);
});

test('pause and resume preserve catalog identity and local records',async()=>{
  const f=fixture(),local=book('https://example.test/local.pdf');
  const a=f.device({books:[local],shelves:base().shelves});
  await a.sync({consent:true});await a.sync();
  const before=structuredClone(a.data[LIBRARY_KEY]);
  await a.sync({mode:'off',datasetEpoch:crypto.randomUUID()});
  assert.deepEqual(a.data[LIBRARY_KEY].known,before.known);
  assert.equal(a.data[LIBRARY_KEY].cursor,before.cursor);
  await a.sync();
  assert.deepEqual(a.data.books.map(b=>b.url),[local.url]);
  assert.equal(a.data[LIBRARY_KEY].cursor,before.cursor);
});

test('automatic reading syncs and a later manual unread reset survives old PDF progress on another device',async()=>{
  const f=fixture(),pdf=book('https://example.test/status.pdf',{libraryFieldTimes:{reading_status:1}});
  const a=f.device({books:[pdf],shelves:base().shelves}),b=f.device();
  await a.sync({consent:true});await b.sync();
  assert.equal(getReadingStatus(b.data.books[0]),'unread');
  b.data.books[0]=promoteReadingStatus({...b.data.books[0],progress:{page:2,operationAt:100}},b.data.books[0],100);
  await b.sync();await a.sync();
  assert.equal(getReadingStatus(a.data.books[0]),'reading');
  a.data.books=updateReadingStatus(a.data.books,a.data.books[0].id,'unread',200);
  await a.sync();await b.sync();
  assert.equal(getReadingStatus(b.data.books[0]),'unread');
  assert.equal(b.data.books[0].progress.page,2);
  assert.equal(getReadingStatus({...b.data.books[0],progress:{page:3,operationAt:201}}),'reading');
  const fresh=f.device();await fresh.sync();
  assert.equal(getReadingStatus({...fresh.data.books[0],progress:{page:2,operationAt:100}}),'unread');
});

// Exercise the same account routing and durable state as a restarted worker.
async function indexedDevice(t,f){
  const {IDBFactory,IDBKeyRange}=await import('fake-indexeddb');
  const {openLibraryDatabase}=await import('../src/indexeddb-library.mjs');
  const {openRoutedAccountLibrary}=await import('../src/indexeddb-routing.mjs');
  const {LIBRARY_LAYOUT_KEY}=await import('../src/account-library-storage.mjs');
  const db=await openLibraryDatabase({factory:new IDBFactory()});
  t.after(()=>db.close());
  const data={[LIBRARY_LAYOUT_KEY]:{version:1},[ACCOUNT_KEY]:{token:'a'.repeat(43),expiresAt:Date.now()+1e6,user:{id:'a'}}};
  const raw={getKeys:async()=>Object.keys(data),get:async()=>clone(data),remove:async()=>{}};
  const locks={request:(name,{mode},fn)=>fn({name,mode})};
  const storage=await openRoutedAccountLibrary(raw,{db,locks,keyRange:IDBKeyRange});
  await storage.migrate();
  const reads={catalog:0,scans:0,digests:0,books:0,writes:0};
  const reset=()=>{for(const k in reads)reads[k]=0;};
  const digest=crypto.subtle.digest.bind(crypto.subtle);
  t.mock.method(crypto.subtle,'digest',(...args)=>{reads.digests++;return digest(...args);});
  const store=createRecordStore(storage);
  const clientStorage={...storage,
    get(keys){
      for(const key of [keys].flat()){
        if(key===LIBRARY_KEY)reads.catalog++;
        if(key==='bookIndex')reads.scans++;
        if(key.startsWith('book:'))reads.books++;
      }
      return storage.get(keys);
    },
    commitCatalogPage(input){reads.writes++;return storage.commitCatalogPage(input);},
    set(...args){reads.writes++;return storage.set(...args);},
    readSnapshot(keys){reads.scans++;return storage.readSnapshot(keys);}
  };
  const sync=(opts={})=>createCloudLibrary(clientStorage).sync({userId:'a',mode:'orna_cloud',active:async()=>true,
    request:(op,body)=>f.request('a',op,body),...opts});
  const add=async name=>{
    const b=book('https://example.test/'+name+'.pdf',{shelfId:'reading'});
    await store.enroll(b.url,()=>({book:b}));return b;
  };
  return {store,storage,sync,add,reads,reset};
}

test('upgrade projects times a legacy client already acknowledged without replay or a library scan',async t=>{
  const f=fixture(),d=await indexedDevice(t,f);
  const b=await d.add('legacy');await d.add('unchanged');
  await d.sync({consent:true});await d.sync();
  const data=await d.storage.get(LIBRARY_KEY),catalog=data[LIBRARY_KEY];
  delete catalog.readTimesSupported;
  Object.values(catalog.known).find(row=>row.bookId===b.id).last_read_at=100;
  const checkpoint=await d.storage.catalogCheckpoint();
  await d.storage.set(data,{expectedLibraryRevision:checkpoint.libraryRevision,synced:true});
  f.calls.length=0;d.reset();await d.sync();
  assert.equal((await d.store.get(b.id)).lastReadAt,100);
  assert.equal(d.reads.scans,0);
  assert.equal(d.reads.books,1);
  assert.deepEqual(f.calls.map(c=>[c.op,c.body.after]),[['list',checkpoint.cursor]]);
  d.reset();await d.sync();
  assert.deepEqual(d.reads,{catalog:0,scans:0,digests:0,books:0,writes:0});
});
test('reading alone dirties one indexed record and a concurrent read prevents a false clean checkpoint',async t=>{
  const f=fixture(),d=await indexedDevice(t,f);
  await d.add('other');const b=await d.add('read');
  await d.sync({consent:true});await d.sync();
  const current={...b,lastReadAt:100,readingStatus:'reading'};
  await d.store.update(current,b);await d.sync();await d.sync();
  const read={...current,lastReadAt:200};
  await d.store.update(read,current);
  assert.deepEqual((await d.storage.catalogCheckpoint()).dirtyIds,[b.id]);
  d.reset();f.calls.length=0;await d.sync();
  assert.equal(d.reads.scans,0);
  assert.equal(d.reads.books,1);
  assert.equal(d.reads.digests,0);
  assert.deepEqual(f.calls.at(-1).body.changes.map(c=>c.last_read_at),[200]);
  await d.sync();
  const page={...read,lastOpenedAt:500,progress:{page:2,operationAt:300},readSeconds:60};
  await d.store.update(page,read);
  d.reset();await d.sync();
  assert.deepEqual(d.reads,{catalog:0,scans:0,digests:0,books:0,writes:0});
  await assert.rejects(d.sync({request:async(op,body)=>{
    const res=await f.request('a',op,body);
    await d.store.update({...page,lastReadAt:400},page);
    return res;
  }}),/revision changed/);
  await d.sync();
  assert.equal(f.calls.at(-1).body.changes[0].last_read_at,400);
});
test('a CAS conflict retains the later offline read for retry and the competing remote rename',async t=>{
  const f=fixture(),d=await indexedDevice(t,f),b=await d.add('race'),peer=f.device();
  await d.sync({consent:true});await d.sync();await peer.sync();
  await d.store.update({...b,lastReadAt:300},b);
  await d.sync({request:async(op,body)=>{
    if(op==='push'){
      Object.assign(peer.data.books[0],{title:'Remote',lastReadAt:200});
      await peer.sync();
    }
    return f.request('a',op,body);
  }});
  assert.equal((await d.store.get(b.id)).title,'Remote');
  assert.equal((await d.store.get(b.id)).lastReadAt,300);
  assert.equal((await d.storage.catalogCheckpoint()).syncedRevision,undefined);
  await d.sync();await peer.sync();
  assert.equal(peer.data.books[0].lastReadAt,300);
  assert.equal(peer.data.books[0].title,'Remote');
});

test('restore hashes each distinct identity once, then empty pull skips books and catalog across worker restarts',async t=>{
  const f=fixture(),books=Array.from({length:65},(_,i)=>book('https://example.test/'+i+'.pdf',{shelfId:'reading'}));
  await f.device({...base(),books}).sync({consent:true});
  const d=await indexedDevice(t,f);
  await d.sync();
  assert.equal(d.reads.digests,65);
  assert.equal((await d.store.list()).books.length,65);
  d.reset();f.calls.length=0;
  await d.sync();
  assert.deepEqual(d.reads,{catalog:0,scans:0,digests:0,books:0,writes:0});
  assert.deepEqual(f.calls.map(c=>[c.op,c.body.after]),[['list',65]]);
});

test('one enrollment hashes once and a title edit reuses its key, even with a pending server echo',async t=>{
  const f=fixture(),d=await indexedDevice(t,f);
  await d.sync({consent:true});
  const b=await d.add('changed');d.reset();
  await d.sync();
  assert.equal(d.reads.digests,1);assert.equal(d.reads.scans,0);
  assert.equal(d.reads.writes,2,'journal before the request, acknowledgement after it');
  await d.store.update({...b,title:'New title'},b);
  d.reset();await d.sync();
  assert.equal(d.reads.digests,0);assert.equal(d.reads.scans,0);
  assert.equal([...f.accounts.get('a').rows.values()][0].payload.title,'New title');
  await d.sync();
  const next=await d.store.get(b.id);
  await d.store.update({...next,progress:{page:1},readSeconds:1},next,{coverStatuses:{[b.id]:{state:'ready'}}});
  d.reset();await d.sync();
  assert.deepEqual(d.reads,{catalog:0,scans:0,digests:0,books:0,writes:0});
  await d.store.update({...next,progress:{page:2}},await d.store.get(b.id));
  await d.sync();
  assert.equal([...f.accounts.get('a').rows.values()][0].payload.reading_status,'reading');
});

test('a failed page, quota or lost push cannot certify a clean library',async t=>{
  const f=fixture(),d=await indexedDevice(t,f);
  const books=Array.from({length:45},(_,i)=>book('https://example.test/'+i+'.pdf',{shelfId:'reading'}));
  await f.device({...base(),books}).sync({consent:true});
  await assert.rejects(d.sync({request:(op,body)=>{
    if(body.after===20)throw Error('offline');return f.request('a',op,body);
  }}),/offline/);
  assert.equal((await d.store.list()).books.length,20);
  f.calls.length=0;await d.sync();assert.equal(f.calls[0].body.after,20);
  assert.equal((await d.store.list()).books.length,45);
  await d.add('retry');f.setQuota(true);
  await assert.rejects(d.sync(),{code:'record_quota_exceeded'});
  f.setQuota(false);f.lose();
  await assert.rejects(d.sync(),/response lost/);
  await d.sync();await d.sync();
  assert.equal((await d.store.list()).books.length,46);
  assert.equal(f.accounts.get('a').rows.size,46);
  const pushes=f.calls.filter(c=>c.op==='push');
  assert.equal(pushes.length,2);
  assert.equal(pushes[0].body.changes[0].mutation_id,pushes[1].body.changes[0].mutation_id);
  d.reset();await d.sync();assert.equal(d.reads.scans,0);
});

test('abort after receiving a page leaves the previous durable cursor and rows intact',async t=>{
  const f=fixture(),d=await indexedDevice(t,f);
  const books=Array.from({length:45},(_,i)=>book('https://example.test/'+i+'.pdf',{shelfId:'reading'}));
  await f.device({...base(),books}).sync({consent:true});
  const controller=new AbortController();
  await assert.rejects(d.sync({signal:controller.signal,request:async(op,body)=>{
    const response=await f.request('a',op,body);
    if(body.after===20)controller.abort();
    return response;
  }}),{name:'AbortError'});
  assert.equal((await d.store.list()).books.length,20);
  f.calls.length=0;await d.sync();
  assert.equal(f.calls[0].body.after,20);
  assert.equal((await d.store.list()).books.length,45);
});

test('first sync of an enrolled local PDF does not rewrite membership or scan existing books',async t=>{
  const {createEnrolledBook}=await import('../src/core.mjs');
  const f=fixture(),d=await indexedDevice(t,f);
  await d.add('online');await d.sync({consent:true});await d.sync();
  const book=createEnrolledBook({url:'file:///device/a.pdf',title:'Private'},123,'reading');
  await d.store.enroll(book.url,()=>({book}));d.reset();
  await d.sync();
  assert.equal(d.reads.scans,0);assert.equal(d.reads.digests,1);
  const saved=await d.store.get(book.id);
  assert.equal(saved.cloudLocalId,book.id);
  assert.equal(f.calls.at(-1).body.changes[0].payload.local_id,saved.cloudLocalId);
  assert.equal((await d.store.list()).books.length,2);
});

test('remote edits merge into dirty rows without loading unrelated books or masking late writes',async t=>{
  const f=fixture(),d=await indexedDevice(t,f);
  const b=await d.add('one');await d.add('two');await d.sync({consent:true});await d.sync();
  const other=f.device();await other.sync();
  other.data.books.find(r=>r.url===b.url).readingStatus='finished';await other.sync();
  await d.store.update({...b,title:'Offline edit'},b);d.reset();
  await d.sync();assert.equal(d.reads.scans,0);
  const after=await d.store.get(b.id);
  assert.equal(after.title,'Offline edit');assert.equal(after.readingStatus,'finished');
  await d.sync();await other.sync();
  assert.equal(other.data.books.find(r=>r.url===b.url).title,'Offline edit');
  await assert.rejects(d.sync({request:async(op,body)=>{
    const page=await f.request('a',op,body);
    await d.store.update({...after,title:'During pull'},after);
    return page;
  }}),/revision changed/);
  await d.sync();await other.sync();
  assert.equal(other.data.books.find(r=>r.url===b.url).title,'During pull');
  assert.equal((await d.store.list()).books.length,2);
});

test('a remote deletion racing a single dirty record leaves all unrelated records in place',async t=>{
  const f=fixture(),d=await indexedDevice(t,f),b=await d.add('remove'),keep=await d.add('keep');
  await d.sync({consent:true});await d.sync();
  const other=f.device();await other.sync();
  await d.store.update({...b,title:'Edit'},b);
  const once=async(op,body)=>{
    if(op==='push'){
      const id=other.data.books.find(r=>r.url===b.url).id;
      await other.remove(id,100);await other.sync();
    }
    return f.request('a',op,body);
  };
  await d.sync({request:once});await d.sync();
  assert.deepEqual((await d.store.list()).books.map(b=>b.id),[keep.id]);
});

test('paginated restore batches final PDF data without rereading past pages',async t=>{
  const f=fixture(),books=Array.from({length:81},(_,i)=>book('https://example.test/many-'+i+'.pdf'));
  await f.device({books,shelves:[...base().shelves,category]}).sync({consent:true});
  for(const row of f.accounts.get('a').rows.values()){
    if(row.payload.kind==='record')row.pdf_metadata={page_count:42,cover_id:crypto.randomUUID()};
  }
  const d=await indexedDevice(t,f);
  const {IDBIndex,IDBObjectStore}=await import('fake-indexeddb');
  const getAll=IDBIndex.prototype.getAll,put=IDBObjectStore.prototype.put;
  const more=[],commit=d.storage.commitCatalogPage;
  t.mock.method(d.storage,'commitCatalogPage',input=>{
    more.push(input.morePages);
    return commit(input);
  });
  let membershipScans=0,catalogRowsWritten=0;
  const add=IDBObjectStore.prototype.add;
  let pending=0,peak=0;
  t.mock.method(IDBObjectStore.prototype,'add',function(...args){
    const request=add.apply(this,args);
    if(this.name==='records'){
      peak=Math.max(peak,++pending);
      request.addEventListener('success',()=>pending--);
    }
    return request;
  });
  t.mock.method(IDBIndex.prototype,'getAll',function(...args){
    if(this.name==='membership')membershipScans++;
    return getAll.apply(this,args);
  });
  t.mock.method(IDBObjectStore.prototype,'put',function(value,...args){
    if(this.name==='metadata'&&value.key===LIBRARY_KEY)catalogRowsWritten+=Object.keys(value.value.known).length;
    return put.call(this,value,...args);
  });
  await d.sync();
  assert.equal(membershipScans,1,'only the initial local snapshot may read membership');
  assert.equal(catalogRowsWritten,82,'compact the catalog just once');
  assert.equal(peak,20,'queue one page of inserts at a time');
  assert.deepEqual(more,[true,true,true,true,false]);
  const restored=await d.store.list(['shelves',LIBRARY_KEY]);
  assert.deepEqual(restored.books.map(b=>b.url),books.map(b=>b.url));
  assert.equal(restored[LIBRARY_KEY].cursor,82);
  assert.ok(restored.books.every(b=>b.pdfMetadata.pageCount===42&&b.cloudPdfMetadata.coverId&&b.shelfId===category.id));
  assert.equal(restored.shelves.find(s=>s.id===category.id).name,category.name);
});

test('crash between pages, a local edit and a newer remote edit all survive resume',async t=>{
  const f=fixture(),books=Array.from({length:65},(_,i)=>book('https://example.test/resume-'+i+'.pdf',{shelfId:'reading',lastReadAt:100+i}));
  const peer=f.device({...base(),books});
  await peer.sync({consent:true});
  const d=await indexedDevice(t,f);
  await assert.rejects(d.sync({request:(op,body)=>{
    if(body.after===40)throw Error('disconnect');return f.request('a',op,body);
  }}),/disconnect/);
  const first=await d.store.list([LIBRARY_KEY]);
  assert.equal(first[LIBRARY_KEY].cursor,40);
  assert.equal(Object.keys(first[LIBRARY_KEY].known).length,40);
  const saved=first.books[0];
  assert.equal(saved.lastReadAt,100);
  await d.store.update({...saved,title:'Offline rename',lastReadAt:500},saved);
  peer.data.books[0].readingStatus='finished';await peer.sync();
  f.calls.length=0;await d.sync();
  assert.equal(f.calls[0].body.after,40);
  const restored=await d.store.list([LIBRARY_KEY]);
  assert.equal(restored.books.length,65);
  assert.equal(restored.books[0].id,saved.id);
  assert.equal(restored.books[0].title,'Offline rename');
  assert.equal(restored.books[0].readingStatus,'finished');
  assert.equal(Object.keys(restored[LIBRARY_KEY].known).length,65);
  await peer.sync();
  assert.equal(peer.data.books[0].title,'Offline rename');
  assert.equal(peer.data.books[0].lastReadAt,500);
  assert.equal(restored.books.at(-1).lastReadAt,164);
});

test('a reset server cursor supersedes an interrupted restore and preserves local records',async t=>{
  const f=fixture(),d=await indexedDevice(t,f);
  const books=Array.from({length:21},(_,i)=>book('https://example.test/reset-'+i+'.pdf',{shelfId:'reading'}));
  await f.device({...base(),books}).sync({consent:true});
  await assert.rejects(d.sync({request:(op,body)=>{
    if(body.after===20)throw Error('disconnect');
    return f.request('a',op,body);
  }}),/disconnect/);
  f.accounts.delete('a');
  await f.device({...base(),books:[books[20]]}).sync({consent:true});
  f.calls.length=0;
  await d.sync();
  assert.deepEqual(f.calls.slice(0,2).map(c=>c.body.after),[20,0]);
  await d.sync();
  const restored=await d.store.list([LIBRARY_KEY]);
  assert.deepEqual(restored.books.map(b=>b.url),books.map(b=>b.url));
  assert.equal(restored[LIBRARY_KEY].cursor,21);
  assert.equal(Object.keys(restored[LIBRARY_KEY].known).length,21);
});

test('a legacy local PDF gets a durable cloud identity before a new remote page commits',async t=>{
  const f=fixture(),d=await indexedDevice(t,f);
  const books=Array.from({length:21},(_,i)=>book('https://example.test/normal-'+i+'.pdf',{shelfId:'reading'}));
  await f.device({...base(),books}).sync({consent:true});
  const legacy=book('file:///local.pdf',{id:'legacy',type:'local',shelfId:'reading'});
  await d.store.replace([legacy]);
  await assert.rejects(d.sync({request:(op,body)=>{
    if(body.after===20)throw Error('disconnect');
    return f.request('a',op,body);
  }}),/disconnect/);
  const saved=await d.store.get('legacy');
  assert.ok(saved.cloudLocalId);
  await d.sync();
  assert.equal((await d.store.get('legacy')).cloudLocalId,saved.cloudLocalId);
  assert.equal((await d.store.list()).books.length,22);
});

test('restore validates one page concurrently and rejects a bad identity before committing any row',async t=>{
  const f=fixture(),d=await indexedDevice(t,f);
  const books=Array.from({length:21},(_,i)=>book('https://example.test/verify-'+i+'.pdf',{shelfId:'reading'}));
  await f.device({...base(),books}).sync({consent:true});
  const digest=crypto.subtle.digest;
  let pending=0,peak=0;
  t.mock.method(crypto.subtle,'digest',async(...args)=>{
    peak=Math.max(peak,++pending);
    try{return await digest(...args);}finally{pending--;}
  });
  await assert.rejects(d.sync({request:async(op,body)=>{
    const page=await f.request('a',op,body);
    page.records[19].payload.url=page.records[0].payload.url;
    return page;
  }}),/Invalid library identity/);
  assert.equal((await d.store.list()).books.length,0);
  assert.deepEqual(await d.storage.get(LIBRARY_KEY),{});
  assert.equal(peak,19,'share the first identity check and stay within the page');
});
