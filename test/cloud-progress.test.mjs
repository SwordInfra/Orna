import {fixtureStorage} from './record-storage-fixture.mjs';
import {BOOK_INDEX,bookKey} from '../src/record-store.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {recordKey,createCloudProgress,CLOUD_KEY} from '../src/cloud-progress.mjs';
import {ACCOUNT_KEY} from '../src/account-client.mjs';
import {LIBRARY_KEY,createCloudLibrary} from '../src/cloud-library.mjs';
import {readerProgress} from '../src/reader/progress.mjs';
const token='a'.repeat(43), url='https://example.test/private.pdf?q=secret';
const book=(page=12)=>({id:'local',kind:'pdf',type:'online',tracked:true,url,progress:{version:2,page,updatedAt:100}});
function setup(options){
  const data={books:[book()], [ACCOUNT_KEY]:{token,expiresAt:Date.now()+1e6}};
  let user='a', remote=null, fail=false, mode='off', denied=false, updatedAt=100, preference='source',localSettings={};
  const calls=[];
  const storage=fixtureStorage(data,{onRead:options?.onRead});
  const fetcher=async(path,opts)=>{
    calls.push([path,opts.body?JSON.parse(opts.body):null,opts.headers['X-Orna-Dataset-Epoch']]);
    if(fail)throw Error('offline');
    if(path.endsWith('/settings'))return Response.json({user_id:user,sync_mode:mode,updated_at:updatedAt,online_pdf_preference:preference,...localSettings});
    if(path.endsWith('/me'))return Response.json({user:{id:user}});
    if(denied)return Response.json({error:'sync_mode_inactive'},{status:409});
    const body=JSON.parse(opts.body);
    if(path.endsWith('/pull'))return Response.json({records:remote?[remote]:[]});
    const change=body.changes[0];
    if(change.base_revision!==(remote?.revision||0))return Response.json({results:[{key:change.key,status:'conflict',record:remote}]});
    remote={key:change.key,page:change.page,revision:change.base_revision+1,device_id:change.device_id,mutation_id:change.mutation_id,updated_at:101};
    return Response.json({results:[{key:change.key,status:'applied',record:remote}]});
  };
  return {data,calls,client:createCloudProgress({storage:{local:storage}},fetcher,options),setUser:v=>user=v,setRemote:v=>remote=v,getRemote:()=>remote,setFail:v=>fail=v,setMode:v=>mode=v,setLocalSettings:v=>{localSettings=v;updatedAt++;},setDenied:v=>denied=v,setPreference:v=>{preference=v;updatedAt++;}};
}
test('account-scoped deterministic keys; exclude local files and untracked records',async()=>{
  assert.equal(await recordKey('a',book()),await recordKey('a',{...book(),id:'another',url:url+'#page=7'}));
  assert.notEqual(await recordKey('a',book()),await recordKey('b',book()));
  assert.equal(await recordKey('a',{...book(),url:'file:///private.pdf',type:'local'}),null);
  assert.equal(await recordKey('a',{...book(),tracked:false}),null);
});
test('a pull updates only portable progress and a matching first sync leaves the book untouched',async()=>{
  const s=setup();
  s.setMode('orna_cloud');
  const book=s.data.books[0];
  book.readingStatus='finished';
  book.progress.operationAt=100;
  const key=await recordKey('a',book);
  s.setRemote({key,page:12,revision:1,operation_at:100});
  await s.client.sync();
  assert.equal(s.data.books[0],book,'matching page and operation need no book write');
  s.setRemote({key,page:4,revision:2,operation_at:200});
  await s.client.sync();
  const saved=s.data.books[0];
  assert.ok(saved.progress.updatedAt>book.progress.updatedAt);
  assert.deepEqual(saved,{...book,progress:{version:2,page:4,operationAt:200,updatedAt:saved.progress.updatedAt}});
  assert.equal(s.data[CLOUD_KEY].known[key].revision,2);
  assert.ok(!s.calls.some(([path])=>path.endsWith('/push')));
});

test('opt-in, only opaque progress, remote wins conflicts, backward page, offline retry and account switch',async()=>{
  const s=setup();
  assert.equal((await s.client.sync()).state,'disabled');assert.equal(s.calls.filter(([p])=>p.includes('/progress/')).length,0);
  s.setMode('orna_cloud');await s.client.sync();
  assert.equal(s.getRemote().page,12);
  assert.ok(!JSON.stringify(s.calls).includes('example.test'));
  const pushes=()=>s.calls.filter(([p])=>p.endsWith('/push')).length;
  await s.client.sync();assert.equal(pushes(),1);
  s.data.books=[{...book(5),progress:{version:2,page:5,updatedAt:200}}];
  await s.client.sync();assert.equal(s.getRemote().page,5);
  s.setRemote({...s.getRemote(),page:99,revision:3});
  s.data.books=[book(8)];await s.client.sync();
  assert.equal(s.data.books[0].progress.page,99);assert.equal(s.data.books[0].readingStatus,'reading');
  s.data.books=[book(15)];s.setFail(true);await assert.rejects(s.client.sync());assert.equal(s.data.books[0].progress.page,15);
  s.setFail(false);await s.client.sync();assert.equal(s.getRemote().page,15);
  s.setUser('b');assert.equal((await s.client.sync()).state,'account-changed');
  assert.equal(s.getRemote().page,15);
  s.setMode('off');assert.equal((await s.client.sync()).state,'account-changed');
  assert.equal(s.data.books[0].progress.page,15);
});

test('server mode is authoritative; an unsupported or unavailable mode never publishes progress',async()=>{
  const s=setup();
  s.setMode('orna_cloud');await s.client.sync();
  const count=()=>s.calls.filter(([p])=>p.includes('/progress/')).length;
  let before=count();
  s.data.books=[book(8)];s.setMode('off');
  assert.equal((await s.client.sync()).state,'disabled');assert.equal(count(),before);
  s.setMode('google_drive');assert.equal((await s.client.sync()).state,'unsupported');assert.equal(count(),before);
  s.setMode('evernote');assert.equal((await s.client.sync()).state,'unsupported');assert.equal(count(),before);
  s.setFail(true);await assert.rejects(s.client.sync());assert.equal(count(),before);
  s.setFail(false);s.setMode('orna_cloud');s.setDenied(true);
  assert.equal((await s.client.sync()).state,'mode-changed');
  assert.equal(s.data.books[0].progress.page,8);
  s.setDenied(false);await s.client.sync();
  assert.equal(s.data.books[0].progress.page,12);
});
test('new account requires explicit device attachment before uploading local records',async()=>{
  const s=setup();s.setMode('orna_cloud');await s.client.sync();
  s.setUser('b');s.setRemote(null);
  assert.equal((await s.client.sync()).state,'account-changed');assert.equal(s.getRemote(),null);
  await s.client.attach();await s.client.sync();assert.equal(s.getRemote().page,12);
});

test('targeted sync immediately pulls one selected PDF outside the rotating batch',async()=>{
  const s=setup();
  s.setMode('orna_cloud');
  const target={...book(),id:'target',url:'https://example.test/target.pdf'};
  delete target.progress;
  s.data.books=[...Array.from({length:50},(_,i)=>({...book(),id:'other'+i,url:'https://example.test/other'+i+'.pdf'})),target];
  const key=await recordKey('a',target);
  s.setRemote({key,page:86,revision:2});
  await s.client.sync({bookIds:['target']});
  assert.deepEqual(s.calls.find(([p])=>p.endsWith('/pull'))[1],{keys:[key]});
  assert.equal(s.data.books.at(-1).progress.page,86);
  assert.equal(s.data[CLOUD_KEY].cursor,0);
  const before=s.calls.length;
  await s.client.sync({bookIds:['missing']});
  assert.equal(s.calls.slice(before).filter(([p])=>p.includes('/progress/')).length,0);
});

test('full refresh reconciles all saved online PDFs including unopened records beyond the first batch',async()=>{
  const token='a'.repeat(43);
  const books=Array.from({length:47},(_,i)=>({...book(),id:'b'+i,url:'https://example.test/b'+i+'.pdf'}));
  const rows=new Map(await Promise.all(books.map(async b=>{const key=await recordKey('a',b);return [key,{key,page:86,revision:2}];})));
  const data={books,[ACCOUNT_KEY]:{token,expiresAt:Date.now()+1e6}};
  const local=fixtureStorage(data);
  let pulls=0;
  const client=createCloudProgress({storage:{local}},async(path,opts)=>{
    if(path.endsWith('/settings'))return Response.json({user_id:'a',sync_mode:'orna_cloud',updated_at:1});
    assert.ok(path.endsWith('/pull'),'an initial pull must not push stale local progress');
    pulls++;
    const {keys}=JSON.parse(opts.body);
    assert.ok(keys.length<=20);
    return Response.json({records:keys.map(k=>rows.get(k))});
  });
  await client.sync({all:true});
  assert.equal(pulls,3);
  assert.ok(data.books.every(b=>b.progress.page===86&&b.readingStatus==='reading'));
});

test('pausing cloud keeps the last operation time and accepts a later offline backward turn',async()=>{
  const s=setup();
  s.setMode('orna_cloud');
  const key=await recordKey('a',s.data.books[0]);
  s.setRemote({key,page:86,revision:2,operation_at:200});
  await s.client.sync();
  s.setMode('off');
  await s.client.sync();
  const restored=s.data.books[0];
  assert.equal(restored.progress.operationAt,200);
  assert.equal(readerProgress(restored,12,100,300),restored);
  s.data.books=[readerProgress(restored,1,300,300)];
  await s.client.sync();
  assert.equal(s.getRemote().page,86);
  assert.equal(s.data.books[0].readingStatus,'reading');
  s.setMode('orna_cloud');await s.client.sync();
  assert.equal(s.getRemote().page,1);
  const change=s.calls.find(([path])=>path.endsWith('/push'))[1].changes[0];
  assert.equal(change.operation_at,300);
  assert.equal(change.base_revision,2);
});

test('changing URL preference does not erase an observed progress revision or lose a pending local page',async()=>{
  const s=setup();s.setMode('orna_cloud');
  s.data.books=[book(1)];await s.client.sync();
  s.data.books=[book(45)];s.setPreference('cloud');await s.client.sync();
  assert.equal(s.data.books[0].progress.page,45);assert.equal(s.getRemote().page,45);
  s.data.books=[book(38)];s.setPreference('source');await s.client.sync();
  assert.equal(s.getRemote().page,38);
  s.setRemote({...s.getRemote(),page:72,revision:s.getRemote().revision+1});
  s.data.books=[book(40)];s.setPreference('cloud');await s.client.sync();
  assert.equal(s.data.books[0].progress.page,72);
});

test('read-only foreground sync pulls a remote page or defers the local push without losing the CAS baseline',async()=>{
  const s=setup();s.setMode('orna_cloud');await s.client.sync();
  const key=await recordKey('a',s.data.books[0]);
  s.data.books=[book(44)];
  const before=s.calls.filter(([p])=>p.endsWith('/push')).length;
  await s.client.sync({bookIds:['local'],pullOnly:true});
  assert.equal(s.data.books[0].progress.page,44);assert.equal(s.getRemote().page,12);
  assert.equal(s.calls.filter(([p])=>p.endsWith('/push')).length,before);
  assert.equal(s.data[CLOUD_KEY].known[key].revision,1);
  await s.client.sync({bookIds:['local']});assert.equal(s.getRemote().page,44);
  s.setRemote({...s.getRemote(),page:27,revision:s.getRemote().revision+1});
  await s.client.sync({bookIds:['local'],pullOnly:true});
  assert.equal(s.data.books[0].progress.page,27);
});

test('one foreground snapshot includes catalog consent and rejects another account before navigation',async()=>{
  const reads=[];
  const library=createCloudLibrary({get:async()=>{throw Error('duplicate catalog read');}});
  const s=setup({library,onRead:keys=>reads.push(keys),pdfStorage:{sessionScope:async()=>'scope'}});
  s.data[CLOUD_KEY]={settingsScope:'scope',userId:'a',mode:'orna_cloud',known:{},pending:{},cursor:0};
  s.data[LIBRARY_KEY]={userId:'other'};
  let ready=0;
  const pull=()=>s.client.sync({bookIds:['local'],pullOnly:true,onCatalogReady:()=>ready++});
  assert.equal((await pull()).state,'account-changed');
  assert.equal(ready,0);
  assert.equal(s.calls.length,0);
  const group=reads.filter(keys=>keys.includes(LIBRARY_KEY));
  assert.equal(group.length,1);
  assert.ok([CLOUD_KEY,BOOK_INDEX,bookKey('local')].every(key=>group[0].includes(key)));
  s.data[LIBRARY_KEY]={userId:'a',consentRequired:true};
  assert.equal((await pull()).consentRequired,true);
  assert.equal(ready,1);
});

test('unchanged foreground pulls keep the durable baseline but still check the server',async()=>{
  const reads=[];
  const s=setup({onRead:keys=>reads.push(keys),pdfStorage:{sessionScope:async()=>'session',configure:async()=>{}}});
  s.setMode('orna_cloud');
  await s.client.sync();
  const pull=()=>s.client.sync({bookIds:['local'],pullOnly:true});
  const cfg=s.data[CLOUD_KEY];
  s.calls.length=0;reads.length=0;
  await pull();
  const selected=reads.filter(keys=>keys.includes(BOOK_INDEX)||keys.includes(bookKey('local')));
  assert.equal(selected.length,1);
  assert.ok([CLOUD_KEY,BOOK_INDEX,bookKey('local')].every(key=>selected[0].includes(key)));
  assert.equal(s.data[CLOUD_KEY],cfg,'no storage write for timestamps alone');
  assert.equal(s.calls.filter(([path])=>path.endsWith('/pull')).length,1);
  const remote=s.getRemote();
  s.setRemote({...remote,revision:remote.revision+1});
  await pull();
  assert.equal(s.data[CLOUD_KEY].known[remote.key].revision,remote.revision+1);
  const next=s.data[CLOUD_KEY];
  next.pending[remote.key]={bookId:'local',base_revision:remote.revision+1,page:45};
  await pull();
  assert.ok(!s.data[CLOUD_KEY].pending[remote.key],'persist reconciliation even on the same page');
});

test('targeted progress reuses account-scoped key index across cloned snapshots and invalidates changed identities',async()=>{
  const s=setup();s.setMode('orna_cloud');
  const selected=book();
  const key=await recordKey('a',selected);
  s.setRemote({key,page:86,revision:2});
  s.data.books=[selected,...Array.from({length:100},(_,i)=>({...book(),id:'other'+i,url:'https://example.test/'+i+'.pdf'}))];
  const subtle=crypto.subtle,original=subtle.digest;
  let hashes=0;
  subtle.digest=function(...args){hashes++;return original.apply(this,args);};
  const sync=()=>s.client.sync({bookIds:['local'],pullOnly:true});
  const pulls=()=>s.calls.filter(([p])=>p.endsWith('/pull')).length;
  try{
    await sync();assert.equal(s.data.books[0].progress.page,86);
    hashes=0;
    s.data.books[0]={...s.data.books[0],title:'Renamed',progress:{version:2,page:87,updatedAt:200}};
    await sync();
    assert.equal(hashes,0,'unchanged catalog identity must not be rehashed');
    assert.equal(s.data.books[0].progress.page,87,'dirty local progress is retained');
    // A duplicate normalized URL excludes both records, not just the target.
    s.data.books.push({...selected,id:'duplicate',url:selected.url+'#page=9'});
    let before=pulls();await sync();assert.equal(pulls(),before);
    s.data.books.pop();await sync();assert.equal(pulls(),before+1);
    // Replacing a local ID must not carry a former record's CAS baseline.
    s.data.books[0]={...selected,id:'replacement'};
    await s.client.sync({bookIds:['replacement'],pullOnly:true});
    assert.equal(s.data[CLOUD_KEY].known[key].bookId,'replacement');
    assert.equal(s.data.books[0].progress.page,86);
    s.data.books.reverse();
    hashes=0;await s.client.sync({bookIds:['replacement'],pullOnly:true});
    assert.equal(hashes,0,'reordering does not require new hashes');
    s.setUser('b');s.setRemote(null);
    await s.client.attach();
    hashes=0;await s.client.sync({bookIds:['replacement'],pullOnly:true});
    assert.ok(hashes>0,'new account must build its own keys');
    hashes=0;await s.client.sync({bookIds:['replacement'],pullOnly:true});
    assert.equal(hashes,0,'new account reuses only its own index');
    assert.ok(s.data[CLOUD_KEY].known[await recordKey('b',selected)]);
    assert.ok(!s.data[CLOUD_KEY].known[key]);
  }finally{subtle.digest=original;}
});

test('index excludes distinct URLs that hash to a colliding key and rebuilds when eligibility changes',async()=>{
  const s=setup();s.setMode('orna_cloud');
  const a=book(),b={...book(),id:'other',url:'https://example.test/other.pdf'};
  s.data.books=[a,b];
  const subtle=crypto.subtle,original=subtle.digest;
  subtle.digest=async()=>new Uint8Array(32).buffer;
  try{
    const key=await recordKey('a',a);
    s.setRemote({key,page:86,revision:2});
    const sync=()=>s.client.sync({bookIds:[a.id],pullOnly:true});
    const pulls=()=>s.calls.filter(([p])=>p.endsWith('/pull')).length;
    await sync();assert.equal(pulls(),0);
    s.data.books[1].tracked=false;
    await sync();assert.equal(pulls(),1);assert.equal(s.data.books[0].progress.page,86);
    s.data.books[1].tracked=true;
    await sync();assert.equal(pulls(),1);
    s.data.books[1].kind='web';
    await sync();assert.equal(pulls(),2);
  }finally{subtle.digest=original;}
});

test('local PDF progress key is account scoped and independent of device file path',async()=>{
  const local={...book(),type:'local',cloudLocalId:crypto.randomUUID(),url:'file:///Users/example/private.pdf'};
  const key=await recordKey('a',local);
  assert.match(key,/^[A-Za-z0-9_-]{43}$/);
  assert.equal(await recordKey('a',{...local,id:'restored',url:''}),key);
  assert.equal(await recordKey('a',{...local,url:'file:///C:/another.pdf'}),key);
  assert.notEqual(await recordKey('b',local),key);
  assert.notEqual(await recordKey('a',{...local,cloudLocalId:crypto.randomUUID()}),key);
});


test('local PDF page progress is independent of file cloud storage when server advertises separate permission',async()=>{
  const s=setup();
  const local={...book(),type:'local',cloudLocalId:crypto.randomUUID(),url:'file:///Users/example/book.pdf'};
  s.data.books=[local];
  s.setMode('orna_cloud');
  s.setLocalSettings({sync_local_pdfs:false,local_pdf_progress_sync:true});
  await s.client.sync();
  assert.equal(s.getRemote()?.page,12);
  const key=await recordKey('a',local);
  s.setRemote({key,page:86,revision:2});
  await s.client.sync({pullOnly:true});
  assert.equal(s.data.books[0].progress.page,86);
  const count=()=>s.calls.filter(([p])=>p.includes('/progress/')).length;
  const before=count();
  s.setLocalSettings({sync_local_pdfs:true,local_pdf_progress_sync:false});
  await s.client.sync();
  assert.equal(count(),before,'explicit permission overrides storage toggle');
  s.setLocalSettings({sync_local_pdfs:false});
  await s.client.sync();
  assert.equal(count(),before,'legacy storage-off semantics preserved');
  s.setLocalSettings({sync_local_pdfs:true});
  await s.client.sync();
  assert.ok(count()>before,'legacy storage-on remains compatible');
});

test('settings refresh does not reset existing progress or send retired epoch headers',async()=>{
  const s=setup();
  s.setMode('orna_cloud');await s.client.sync();
  const previous=structuredClone(s.data[CLOUD_KEY]),remote=structuredClone(s.getRemote());
  s.setLocalSettings({dataset_epoch:crypto.randomUUID()});s.setMode('off');
  await s.client.sync();
  assert.deepEqual(s.data[CLOUD_KEY].known,previous.known);
  assert.deepEqual(s.data[CLOUD_KEY].pending,previous.pending);
  assert.equal(s.data[CLOUD_KEY].deviceId,previous.deviceId);
  s.setMode('orna_cloud');await s.client.sync();
  assert.deepEqual(s.getRemote(),remote);
  assert.ok(s.calls.every(([, ,epoch])=>epoch===undefined));
});

test('a settings refresh preserves progress and its observed revision',async()=>{
  const s=setup();
  s.setMode('orna_cloud');await s.client.sync();
  const known=structuredClone(s.data[CLOUD_KEY].known),before=structuredClone(s.data.books);
  s.setLocalSettings({local_pdf_progress_sync:true});
  await s.client.status(undefined,{refresh:true});
  assert.equal(s.data[CLOUD_KEY].localEnabled,true);
  assert.deepEqual(s.data[CLOUD_KEY].known,known);
  assert.deepEqual(s.data.books,before);
});

test('foreground reading flushes only the incremental catalog, leaving progress and PDF queues alone',async()=>{
  const jobs=[];
  const s=setup({
    library:{sync:async()=>{jobs.push('library');return {consentRequired:false};}},
    pdfMetadata:{sync:async()=>jobs.push('metadata')}
  });
  s.setMode('orna_cloud');
  await s.client.sync({catalogOnly:true});
  assert.deepEqual(jobs,['library']);
  assert.equal(s.calls.some(([url])=>url.includes('/progress/')),false);
});
