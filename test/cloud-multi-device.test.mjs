import {readerViewFixture} from './reader-view-fixture.mjs';
import {fixtureStorage} from './record-storage-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createCloudProgress,recordKey,CLOUD_KEY} from '../src/cloud-progress.mjs';
import {ACCOUNT_KEY} from '../src/account-client.mjs';
import {readerProgress} from '../src/reader/progress.mjs';
import {createReaderObservations,readerInitialObservation} from '../src/reader/observations.mjs';
import {applyNativeProgress,armRestore,readingUrl,edgePdfRecordId} from './legacy-native/native-progress.mjs';

const PDF_URL='https://example.test/book.pdf?q=1';
const credential=token=>({token,expiresAt:Date.now()+60000});
const page=(n,operationAt)=>({version:2,page:n,updatedAt:100,...(operationAt?{operationAt}:{})});
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};

// Independent stores and credentials, shared deterministic CAS service.
// D1 SQL and auth are independently exercised in swordlab-website.
function setup(){
  const tokens=new Map([['a'.repeat(43),'u'],['b'.repeat(43),'u'],['c'.repeat(43),'v']]);
  const modes=new Map([['u',{sync_mode:'orna_cloud',updated_at:1}],['v',{sync_mode:'orna_cloud',updated_at:1}]]);
  const rows=new Map(), mutations=[], requests=[];
  const localId='12345678-1234-4234-8234-123456789abc';
  const setMode=(user,sync_mode)=>modes.set(user,{sync_mode,updated_at:modes.get(user).updated_at+1});
  const server=async(path,opts)=>{
    const user=tokens.get(opts.headers.Authorization.slice(7));
    if(!user)return new Response(null,{status:401});
    const op=path.split('/').at(-1), body=opts.body?JSON.parse(opts.body):null;
    requests.push({user,op,body});
    if(op==='settings')return Response.json({user_id:user,...modes.get(user)});
    if(modes.get(user).sync_mode!=='orna_cloud')return new Response(null,{status:409});
    const rowKey=key=>user+':'+key;
    if(op==='pull')return Response.json({records:body.keys.map(k=>rows.get(rowKey(k))).filter(Boolean)});
    assert.equal(op,'push');
    return Response.json({results:body.changes.map(change=>{
      const {key,page,base_revision,device_id,mutation_id,operation_at}=change;
      const k=rowKey(key);let record=rows.get(k);
      if((record?.revision??0)===base_revision&&record?.mutation_id!==mutation_id&&(!operation_at||!record?.operation_at||operation_at>record.operation_at)){
        record={key,page,revision:base_revision+1,device_id,mutation_id,updated_at:mutations.length+1,operation_at:operation_at??null};
        rows.set(k,record);mutations.push({user,...record});
      }
      const applied=record?.mutation_id===mutation_id&&record.device_id===device_id&&record.page===page&&record.revision===base_revision+1&&record.operation_at===(operation_at??null);
      return {key,status:applied?'applied':'conflict',record};
    })});
  };
  function device(name,token,n,{localPdf=false}={}){
    const book={id:name,tracked:true,kind:'pdf',type:'online',url:PDF_URL+(name==='B'?'#page=2':''),...(n===undefined?{}:{progress:page(n)})};
    if(localPdf)Object.assign(book,{type:'local',url:'file:///'+name+'/book.pdf',cloudLocalId:localId});
    const data={books:[book],[ACCOUNT_KEY]:credential(token.repeat(43))};
    const local=fixtureStorage(data);
    const fault={offline:false,before:null,after:null};
    const createClient=()=>createCloudProgress({storage:{local}},async(path,opts)=>{
      if(fault.offline)throw Error('offline');
      await fault.before?.(path,opts);
      const res=await server(path,opts);
      await fault.after?.(path,opts);
      return res;
    });
    const sample=(n,stamp)=>{data.books=applyNativeProgress(data.books,new Map([[edgePdfRecordId(book.url),{page:n,stamp}]]),stamp*1000);};
    const open=()=>{const b=data.books[0];data.books=[armRestore(b)];return readingUrl(b);};
    return {data,client:createClient(),observe(n,time){const b=data.books[0];data.books=[readerProgress(b,n,time,time)];},restart(){this.client=createClient();},fault,sample,open,get page(){return data.books[0].progress?.page;},setPage:(n,time)=>{data.books[0].progress=page(n,time);},login:t=>{data[ACCOUNT_KEY]=credential(t.repeat(43));}};
  }
  const A=device('A','a',10), B=device('B','b');
  return {A,B,rows,mutations,requests,setMode,tokens,device,enableLocal(user){modes.set(user,{...modes.get(user),local_pdf_progress_sync:true});},latest:async(user='u')=>rows.get(user+':'+await recordKey(user,A.data.books[0]))};
}
test('two devices resume, reverse and never upload stale native restore samples',async()=>{
  const s=setup(),{A,B}=s;
  A.sample(100,1);await A.client.sync();
  await B.client.sync();assert.equal(B.page,100);
  B.sample(12,1);assert.equal(B.page,100);
  assert.equal(new URL(B.open()).hash,'#page=100');
  B.sample(12,1);await B.client.sync();
  assert.equal(s.mutations.length,1);
  B.sample(100,2);await B.client.sync();
  assert.equal(s.mutations.length,1,'restore is not a mutation');
  B.sample(80,3);await B.client.sync();
  await A.client.sync();assert.equal(A.page,80);
  A.sample(100,1);await A.client.sync();
  assert.equal((await s.latest()).page,80);
  assert.equal(s.mutations.length,2);
  assert.notEqual(A.data[CLOUD_KEY].deviceId,B.data[CLOUD_KEY].deviceId);
  assert.ok(!JSON.stringify(s.requests).includes(PDF_URL));
});
test('equal initial local and remote page still protects against an unobserved stale native snapshot',async()=>{
  const s=setup(),{A,B}=s;
  A.setPage(100);await A.client.sync();
  B.setPage(100);await B.client.sync();
  B.sample(12,1);await B.client.sync();
  assert.equal(B.page,100);
  assert.equal((await s.latest()).page,100);
  assert.equal(s.mutations.length,1);
});
test('delayed competing CAS write loses; never replay it against a newer revision',async()=>{
  const s=setup(),{A,B}=s;
  await A.client.sync();await B.client.sync();
  A.setPage(100);B.setPage(80);
  const arrived=deferred(),release=deferred();
  B.fault.before=async path=>{if(path.endsWith('/push')){arrived.resolve();await release.promise;}};
  const late=B.client.sync();await arrived.promise;
  try{await A.client.sync();}finally{release.resolve();}
  await late;
  assert.equal(B.page,100);assert.equal((await s.latest()).revision,2);
  await B.client.sync();assert.equal(s.mutations.length,2);
});
test('lost successful push response is reconciled without a duplicate revision',async()=>{
  const s=setup(),{A,B}=s;
  await A.client.sync();await B.client.sync();
  A.setPage(90);
  A.fault.after=async path=>{if(path.endsWith('/push'))throw Error('lost response');};
  await assert.rejects(A.client.sync(),/lost response/);
  assert.equal(A.page,90);assert.equal((await s.latest()).revision,2);
  A.fault.after=null;await A.client.sync();await B.client.sync();
  assert.equal(B.page,90);assert.equal(s.mutations.length,2);
});
test('offline changes upload if revision unchanged but yield to concurrent confirmed remote revision',async()=>{
  const s=setup(),{A,B}=s;
  await A.client.sync();await B.client.sync();
  A.fault.offline=true;A.setPage(30);
  await assert.rejects(A.client.sync(),/offline/);assert.equal(A.page,30);
  A.fault.offline=false;await A.client.sync();await B.client.sync();
  assert.equal(B.page,30);
  A.fault.offline=true;A.setPage(40);
  await assert.rejects(A.client.sync(),/offline/);
  B.setPage(65);await B.client.sync();
  A.fault.offline=false;await A.client.sync();
  assert.equal(A.page,65);await A.client.sync();
  assert.deepEqual(s.mutations.map(r=>r.page),[10,30,65]);
});
test('disabled mode, expiry and account switching never silently send old account progress',async()=>{
  const s=setup(),{A,B}=s;
  await A.client.sync();await B.client.sync();
  s.setMode('u','off');A.setPage(90);
  assert.equal((await A.client.sync()).state,'disabled');
  assert.equal((await B.client.sync()).state,'disabled');
  s.setMode('u','orna_cloud');await A.client.sync();assert.equal(A.page,90);
  const before=s.requests.length;
  A.data[ACCOUNT_KEY].expiresAt=0;
  assert.equal((await A.client.sync()).state,'signed-out');
  assert.equal(s.requests.length,before);
  A.login('c');
  assert.equal((await A.client.sync()).state,'account-changed');
  assert.equal(await s.latest('v'),undefined);
  await A.client.attach();await A.client.sync();
  assert.equal((await s.latest('v')).page,90);
  A.setPage(20);await A.client.sync();await B.client.sync();
  assert.equal(B.page,90);assert.equal((await s.latest()).page,90);
  assert.equal((await s.latest('v')).page,20);
});
test('matching native baseline on initial reconciliation permits continued reading without reopening',async()=>{
  const s=setup(),{A,B}=s;
  A.sample(100,1);await A.client.sync();
  B.sample(100,1);await B.client.sync();
  assert.equal(B.data.books[0].nativeProgressRestore,undefined);
  B.sample(101,2);await B.client.sync();
  assert.equal((await s.latest()).page,101);
});
test('matching remote page must not repeatedly reset an already armed restore',async()=>{
  const s=setup(),{A,B}=s;
  A.sample(100,1);await A.client.sync();
  B.setPage(100);await B.client.sync();
  B.sample(12,1);
  B.open();
  assert.equal(B.data.books[0].nativeProgressRestore,'armed');
  await B.client.sync();
  assert.equal(B.data.books[0].nativeProgressRestore,'armed');
  B.sample(101,2);await B.client.sync();
  assert.equal((await s.latest()).page,101);
});
test('credential change during pull prevents old response applying or pushing',async()=>{
  const s=setup(),{A,B}=s;
  A.setPage(100);await A.client.sync();
  B.setPage(12);
  B.fault.after=async path=>{if(path.endsWith('/pull'))B.login('c');};
  assert.equal((await B.client.sync()).state,'signed-out');
  assert.equal(B.page,12);
  assert.equal((await B.client.sync()).state,'account-changed');
  assert.equal(s.mutations.length,1);
  assert.equal(await s.latest('v'),undefined);
});

test('lost committed response followed by offline backward reading survives worker restart and reconnect',async()=>{
  const s=setup(),{A,B}=s;
  await A.client.sync();await B.client.sync();
  A.setPage(40);
  A.fault.after=async path=>{if(path.endsWith('/push'))throw Error('lost response');};
  await assert.rejects(A.client.sync(),/lost response/);
  assert.equal((await s.latest()).page,40);
  A.fault.after=null;A.fault.offline=true;A.setPage(5);
  A.restart();
  await assert.rejects(A.client.sync(),/offline/);
  assert.equal(A.page,5);
  A.fault.offline=false;
  await A.client.sync({bookIds:['A'],pullOnly:true});
  assert.equal(A.page,5,'own acknowledged prior write must not overwrite later offline reading');
  await A.client.sync();await B.client.sync();
  assert.equal(B.page,5);
  assert.deepEqual(s.mutations.map(r=>r.page),[10,40,5]);
});

test('a failed uncommitted push retries the exact durable CAS mutation after restart',async()=>{
  const s=setup(),{A}=s;
  await A.client.sync();
  A.setPage(40);
  A.fault.before=async path=>{if(path.endsWith('/push'))throw Error('connection dropped before commit');};
  await assert.rejects(A.client.sync(),/connection dropped/);
  const key=await recordKey('u',A.data.books[0]);
  const queued=A.data[CLOUD_KEY].pending?.[key];
  assert.ok(queued,'persist the mutation before network transmission');
  A.restart();A.fault.before=null;
  await A.client.sync();
  assert.equal((await s.latest()).mutation_id,queued.mutation_id);
  assert.equal((await s.latest()).page,40);
  assert.equal(A.data[CLOUD_KEY].pending[key],undefined);
});

test('later offline reading wins despite remote revision; older offline action cannot win by late arrival',async()=>{
  const s=setup(),{A,B}=s;
  A.setPage(10,1000);await A.client.sync();await B.client.sync();
  assert.equal(B.data.books[0].progress.operationAt,1000,'pull preserves the reading time');
  A.fault.offline=true;A.setPage(5,3000);
  await assert.rejects(A.client.sync(),/offline/);
  B.setPage(80,2000);await B.client.sync();
  A.restart();A.fault.offline=false;
  await A.client.sync({bookIds:['A'],pullOnly:true});
  assert.equal(A.page,5);assert.equal((await s.latest()).page,80);
  await A.client.sync();await B.client.sync();
  assert.equal(B.page,5);assert.equal((await s.latest()).operation_at,3000);
  A.fault.offline=true;A.setPage(100,4000);
  B.setPage(7,5000);await B.client.sync();
  A.fault.offline=false;await A.client.sync();
  assert.equal(A.page,7);assert.equal(A.data.books[0].progress.operationAt,5000);
  assert.deepEqual(s.mutations.map(r=>r.page),[10,80,5,7]);
});

test('CAS conflict retains newer reading and retries against confirmed revision; tied action loses',async()=>{
  const s=setup(),{A,B}=s;
  A.setPage(10,1000);await A.client.sync();await B.client.sync();
  A.setPage(80,2000);B.setPage(5,3000);
  const arrived=deferred(),release=deferred();
  B.fault.before=async path=>{if(path.endsWith('/push')){arrived.resolve();await release.promise;}};
  const late=B.client.sync();await arrived.promise;
  try{await A.client.sync();}finally{release.resolve();}
  await late;assert.equal(B.page,5);
  B.fault.before=null;await B.client.sync();await A.client.sync();
  assert.equal(A.page,5);
  A.setPage(99,3000);await A.client.sync();
  assert.equal(A.page,5);assert.equal((await s.latest()).page,5);
});

test('same-page later reading is an operation, but cloud restores never invent one',async()=>{
  const s=setup(),{A,B}=s;
  A.setPage(10,1000);await A.client.sync();await B.client.sync();
  B.setPage(10,3000);await B.client.sync();
  assert.equal((await s.latest()).operation_at,3000);
  A.setPage(5,2000);await A.client.sync();
  assert.equal(A.page,10);
  const before=s.mutations.length;
  await A.client.sync();await B.client.sync();
  assert.equal(s.mutations.length,before);
});


test('pause preserves exact pending progress mutation across restart and resume',async()=>{
  const s=setup(),{A,B}=s;
  A.setPage(10,1000);await A.client.sync();await B.client.sync();
  A.setPage(40,2000);
  A.fault.before=async path=>{if(path.endsWith('/push'))throw Error('offline before commit');};
  await assert.rejects(A.client.sync(),/offline before commit/);
  const saved=structuredClone(A.data[CLOUD_KEY]);
  A.fault.before=null;s.setMode('u','off');
  assert.equal((await A.client.sync()).state,'disabled');
  assert.deepEqual(A.data[CLOUD_KEY].pending,saved.pending);
  assert.deepEqual(A.data[CLOUD_KEY].known,saved.known);
  A.restart();s.setMode('u','orna_cloud');await A.client.sync();await B.client.sync();
  assert.equal(B.page,40);
  assert.equal((await s.latest()).mutation_id,Object.values(saved.pending)[0].mutation_id);
});

test('paused reading survives lost acknowledgement and later backward navigation',async()=>{
  const s=setup(),{A,B}=s;
  A.setPage(10,1000);await A.client.sync();await B.client.sync();
  A.setPage(40,2000);A.fault.after=async path=>{if(path.endsWith('/push'))throw Error('lost acknowledgement');};
  await assert.rejects(A.client.sync(),/lost acknowledgement/);
  A.fault.after=null;s.setMode('u','off');await A.client.sync();
  const count=s.mutations.length;
  A.setPage(5,3000);await A.client.sync();assert.equal(s.mutations.length,count);
  A.restart();s.setMode('u','orna_cloud');await A.client.sync();await B.client.sync();
  assert.equal(B.page,5);assert.equal((await s.latest()).operation_at,3000);
});


test('direct Reader observations converge across two devices, including a later return to the same page',async()=>{
  const s=setup(),{A,B}=s;
  A.observe(20,1000);await A.client.sync();await B.client.sync();
  assert.equal(B.page,20);
  assert.deepEqual(readerInitialObservation(PDF_URL,100,B.page),{page:20,observe:false});
  A.fault.offline=true;A.observe(5,2000);
  await assert.rejects(A.client.sync(),/offline/);
  // Reader can coalesce a quick turn away and back into one observation.
  let stamp=2900;
  const samples=[];
  const observations=createReaderObservations({now:()=>stamp,send:sample=>{
    samples.push(sample);B.observe(sample.page,sample.operationAt);return {ok:true};
  }});
  observations.capture(21);stamp=3000;observations.capture(20);
  observations.close({flush:true});
  assert.deepEqual(samples,[{page:20,operationAt:3000}]);
  await B.client.sync();
  assert.equal((await s.latest()).operation_at,3000);
  A.restart();A.fault.offline=false;await A.client.sync();
  assert.equal(A.page,20,'older offline action must not win by arriving later');
  B.observe(8,4000);await B.client.sync();await A.client.sync();
  assert.equal(A.page,8);
  const before=s.mutations.length;
  A.observe(8,4000);await A.client.sync();
  assert.equal(s.mutations.length,before,'retrying the same observation is idempotent');
  assert.deepEqual(s.mutations.map(r=>r.page),[20,20,8]);
});

test('an explicit jump within the restored page outranks an earlier offline turn after reconnect',async t=>{
  const {A,B,latest}=setup();
  A.observe(7,1000);await A.client.sync();await B.client.sync();
  A.fault.offline=true;A.observe(5,2000);
  await assert.rejects(A.client.sync(),/offline/);

  const observations=createReaderObservations({now:()=>3000,send:({page,operationAt})=>{
    B.observe(page,operationAt);return {ok:true};
  }});
  const reader=await readerViewFixture(t,{initialPage:B.page,onPage:observations.capture});
  reader.el('zoom-out').onclick();await reader.settle();
  reader.el('scroller').scrollTop+=160;await reader.refresh();
  assert.deepEqual(reader.changes,[],'restore, zoom and scrolling within the page are passive');
  await reader.jump(7);
  observations.close({flush:true});
  await B.client.sync();

  A.restart();A.fault.offline=false;await A.client.sync();await B.client.sync();
  assert.deepEqual([A.page,B.page,(await latest()).operation_at],[7,7,3000]);
  assert.deepEqual(reader.changes,[7],'one intentional jump produces one observation');
  A.observe(5,4000);await A.client.sync();await B.client.sync();
  assert.equal(B.page,5,'a genuinely newer backward turn still wins');
});

test('Reader local PDFs share cloud identity across paths without syncing the path or bypassing consent',async()=>{
  const s=setup(),A=s.device('LocalA','a',undefined,{localPdf:true}),B=s.device('LocalB','b',undefined,{localPdf:true});
  const key=await recordKey('u',A.data.books[0]);
  assert.equal(key,await recordKey('u',B.data.books[0]));
  assert.notEqual(A.data.books[0].url,B.data.books[0].url);
  A.observe(9,1000);await A.client.sync();
  assert.equal(s.rows.has('u:'+key),false,'local progress setting is off');
  s.enableLocal('u');await A.client.sync();await B.client.sync();
  assert.equal(B.page,9);assert.equal(B.data.books[0].progress.operationAt,1000);
  B.observe(3,2000);await B.client.sync();await A.client.sync();
  assert.equal(A.page,3);
  assert.ok(!JSON.stringify(s.requests).includes('file:///'));
  s.setMode('u','off');B.observe(4,3000);await B.client.sync();
  assert.equal(s.rows.get('u:'+key).page,3,'disabled Cloud Sync does not publish');
});
