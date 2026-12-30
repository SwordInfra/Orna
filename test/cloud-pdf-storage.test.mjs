import {fixtureStorage} from './record-storage-fixture.mjs';
import {bookKey} from '../src/record-store.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {createPdfStorage,PDF_STORAGE_KEY} from '../src/cloud-pdf-storage.mjs';
import {libraryKey,LIBRARY_KEY} from '../src/cloud-library.mjs';
import {ACCOUNT_KEY} from '../src/account-client.mjs';
import {createPdfCloudIcon,createRecordUrlGroup,pdfStorageUiChanged} from '../src/pdf-storage-ui.mjs';
import {findTrackedRecord,describeRecordUrl} from '../src/core.mjs';
import {readerProgress} from '../src/reader/progress.mjs';
import {recordKey} from '../src/cloud-progress.mjs';

const book={id:'book',title:'My PDF',url:'https://example.test/a.pdf',kind:'pdf',type:'online',tracked:true};
const payload={kind:'record',source:'online_pdf',url:book.url,title:book.title};
const token='a'.repeat(43),userId='user';
const settings={user_id:userId,sync_mode:'orna_cloud',store_online_pdfs:true,online_pdf_preference:'source'};
test('Reader checks the settled page, preference and credential together before using a shelf grant',async t=>{
  const {api,browser,data,key}=await setup();
  data[ACCOUNT_KEY].user={id:userId};
  const scope=await api.sessionScope();
  const stored={userId,scope,enabled:true,preference:'cloud'};
  data[PDF_STORAGE_KEY]=stored;
  const record={...book,progress:{page:23}};
  data.books=[record];
  const get=t.mock.method(browser.storage.local,'get');
  const read=()=>api.readerBinding(key,book.id,{opening:true});
  assert.deepEqual(await read(),{book:record,scope});
  assert.equal(get.mock.callCount(),1);
  assert.deepEqual(new Set(get.mock.calls[0].arguments[0]),new Set([bookKey(book.id),ACCOUNT_KEY,PDF_STORAGE_KEY]));
  assert.deepEqual(await api.readerBinding(key,book.id),{book:record});
  for(const change of [{scope:'old'},{userId:'other'},{enabled:false},{preference:'source'}]){
    data[PDF_STORAGE_KEY]={...stored,...change};
    assert.deepEqual(await read(),{book:record});
  }
  data[PDF_STORAGE_KEY]=stored;
  data[ACCOUNT_KEY].user={id:'other'};
  assert.equal(await read(),null);
  data[ACCOUNT_KEY].user={id:userId};
  data.books=[{...record,url:'https://example.test/other.pdf'}];
  assert.equal(await read(),null);
  data.books=[];
  assert.equal(await read(),null);
});
async function setup(bookInput=book){
  const book=bookInput,payload=book.type==='local'?{kind:'record',source:'local_pdf',url:null,local_id:book.cloudLocalId,title:book.title}:{kind:'record',source:'online_pdf',url:book.url,title:book.title};
  const key=await libraryKey(userId,payload),path='https://swordlab.dev/api/orna/v1/pdf/'+key;
  const direct='https://'+'a'.repeat(32)+'.r2.cloudflarestorage.com/orna-storage/user/'+key+'/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/My%20PDF.pdf?X-Amz-Signature='+'b'.repeat(64)+'&X-Amz-Date='+new Date().toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z/,'Z')+'&X-Amz-Expires=7200';
  const data={books:[book],[ACCOUNT_KEY]:{token,expiresAt:Date.now()+100000},[LIBRARY_KEY]:{userId,mode:'orna_cloud',known:{[key]:{payload}}}};
  let allowed=true,stored=false,sourceError=false,requests=[],parts=[],sourceSize=0,oversize=false,hold=null,quota=false,openUrl=direct,cacheVersion,openError=null,openHook=null,statusError=null;
  const writes=[];
  const browser={storage:{local:fixtureStorage(data,{onWrite:keys=>writes.push(keys)})},permissions:{contains:async()=>allowed},extension:{isAllowedFileSchemeAccess:async()=>allowed}};
  const fetcher=async(url,options)=>{
    requests.push([url,options.method,options.headers?.Authorization,options.headers?.['X-Orna-Dataset-Epoch'],options.headers?.['X-Orna-Reset-Version']]);
    if(url===book.url){
      assert.equal(options.credentials,'omit');assert.equal(options.headers?.Authorization,undefined);
      if(hold)await hold;
      if(oversize)return new Response('%PDF-',{headers:{'Content-Length':String(1024**3+1)}});
      return sourceError?new Response('html'):sourceSize?new Response(Object.assign(new Uint8Array(sourceSize),new TextEncoder().encode('%PDF-'))):new Response('%PDF-1.7 test');
    }
    if(url.startsWith(direct)){assert.equal(options.headers?.Authorization,undefined);assert.equal(options.method,'PUT');parts.push(options.body.byteLength);return new Response(null,{headers:{ETag:'c'.repeat(32)}});}
    assert.equal(options.headers.Authorization,'Bearer '+token);
    if(url===path&&options.method==='GET')return statusError?Response.json({error:statusError},{status:statusError==='pdf_missing'?404:409}):Response.json({status:stored?'stored':'missing'});
    if(url===path+'/upload-start')return Response.json({session:'session',partSize:8*1024*1024,maxBytes:1024**3});
    if(url===path+'/upload-part'){if(quota)return Response.json({error:'storage_quota_exceeded'},{status:409});const part=JSON.parse(options.body);assert.equal(part.partNumber,parts.length+1);return Response.json({url:direct+'&uploadId=upload&partNumber='+part.partNumber});}
    if(url===path+'/upload-complete'){assert.equal(JSON.parse(options.body).size,parts.reduce((a,b)=>a+b,0));stored=true;return Response.json({status:'stored'});}
    if(url===path+'/upload-abort')return Response.json({status:'aborted'});
    if(url===path+'/open-direct'){await openHook?.();return openError?Response.json({error:openError},{status:409}):Response.json({url:openUrl,cache_version:cacheVersion});}
    assert.fail('unexpected URL '+url);
  };
  const api=createPdfStorage(browser,fetcher);
  return {api,browser,fetcher,writes,data,key,path,requests,parts,large:n=>sourceSize=n,oversize:()=>oversize=true,deny:()=>allowed=false,fail:()=>sourceError=true,recover:()=>sourceError=false,hold:p=>hold=p,quota:v=>quota=v,stored:v=>stored=v,openUrl:v=>openUrl=v,cacheVersion:v=>cacheVersion=v,openError:v=>openError=v,openHook:v=>openHook=v,statusError:v=>statusError=v};
}
test('opt-in and catalog consent; source never receives account bearer; archive only once',async()=>{
  const {api,data,key,requests}=await setup();
  await api.configure({...settings,store_online_pdfs:false});
  await api.sync();assert.equal(requests.length,0);
  await api.configure(settings);
  data[LIBRARY_KEY].consentRequired=true;await api.sync();assert.equal(requests.length,0);
  data[LIBRARY_KEY].consentRequired=false;
  await api.sync();
  assert.equal((await api.snapshot()).records.book.status,'stored');
  assert.deepEqual(requests.map(r=>r[1]),['GET','POST','GET','POST','PUT','POST']);
  await api.sync();assert.equal(requests.filter(r=>r[1]==='PUT').length,1);
  assert.equal(await api.open(book),null);
  assert.match((await api.open(book,{forCover:true})).url,/r2\.cloudflarestorage\.com/,'archived content can generate a cover independent of reader preference');
  await api.configure({...settings,online_pdf_preference:'cloud'});
  assert.match((await api.open(book)).url,/r2\.cloudflarestorage\.com/);
  data[ACCOUNT_KEY]={token:'b'.repeat(43),expiresAt:Date.now()+100000};
  assert.deepEqual((await api.snapshot()).records,{});
  assert.equal(await api.open(book),null);
  assert.equal(data[PDF_STORAGE_KEY].records.book.status,'stored');
});
// A quota response belongs to one pending mutation, not to the book forever.
function rejectAddition(catalog,book,key){
  const mutation_id=crypto.randomUUID();
  const record=book.type==='local'?{kind:'record',source:'local_pdf',local_id:book.cloudLocalId}
    :{kind:'record',source:'online_pdf',url:book.url};
  (catalog.pending??={})[key]={mutation_id,payload:record};
  (catalog.quotaRejected??={})[key]={bookId:book.id,mutationId:mutation_id,at:Date.now()};
}

async function appendConfirmed(f,count){
  const paths=[f.path];
  for(let i=1;i<=count;i++){
    const next={...book,id:'ready-'+i,url:'https://example.test/ready-'+i+'.pdf'};
    const confirmed={...payload,url:next.url};
    const key=await libraryKey(userId,confirmed);
    f.data[LIBRARY_KEY].known[key]={payload:confirmed};
    f.data.books.push(next);paths.push('https://swordlab.dev/api/orna/v1/pdf/'+key);
  }
  return paths;
}

test('a pending addition holds a place until an explicit rejection, and rejoins after confirmation',async()=>{
  const f=await setup(),catalog=f.data[LIBRARY_KEY],paths=await appendConfirmed(f,5);
  delete catalog.known[f.key];
  rejectAddition(catalog,book,f.key);
  const pending=catalog.pending[f.key],rejected=catalog.quotaRejected[f.key];
  const calls=[],api=createPdfStorage(f.browser,async url=>{calls.push(url);return Response.json({status:'stored'});});
  await api.configure(settings);
  // The old refusal cannot be applied to a subsequent edit.
  pending.mutation_id=crypto.randomUUID();
  await api.sync();assert.deepEqual(calls.splice(0),paths.slice(1,5));
  rejected.mutationId=pending.mutation_id;
  await api.sync();assert.deepEqual(new Set(calls.splice(0)),new Set(paths.slice(1)));
  delete catalog.pending[f.key];catalog.known[f.key]={payload};
  await api.sync();assert.equal(calls[0],f.path);
});

test('five temporary errors reserve their slots across restarts and back off before GET',async t=>{
  const f=await setup(),paths=await appendConfirmed(f,5);
  let now=Date.now(),offline=true;
  t.mock.method(Date,'now',()=>now);
  f.data[ACCOUNT_KEY].expiresAt=now+86400000;
  const calls=[],fetcher=async url=>{
    calls.push(url);
    if(!offline)return Response.json({status:'stored'});
    if(url===f.path)throw new DOMException('timed out','TimeoutError');
    return Response.json({error:'unavailable'},{status:500});
  };
  const api=createPdfStorage(f.browser,fetcher);
  await api.configure(settings);await api.sync();
  assert.deepEqual(calls.splice(0),paths.slice(0,5));
  const restarted=createPdfStorage(f.browser,fetcher);
  await restarted.sync();
  assert.deepEqual(calls,[]);
  assert.equal((await restarted.snapshot()).records.book.attempts,1);
  now+=120000;offline=false;
  await restarted.sync();
  assert.deepEqual(calls.splice(0),paths.slice(0,5));
  await restarted.sync();
  assert.equal(calls[0],paths[5]);
});

test('a storage refusal during upload releases its slot immediately and can recover on the same plan',async t=>{
  const f=await setup(),paths=await appendConfirmed(f,5);
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);f.data[ACCOUNT_KEY].expiresAt=now+86400000;
  const calls=[],api=createPdfStorage(f.browser,async(url,options)=>{
    if(paths.slice(1).includes(url)){calls.push(url);return Response.json({status:'stored'});}
    return f.fetcher(url,options);
  });
  await api.configure(settings);f.quota(true);await api.sync();
  const row=(await api.snapshot()).records.book;
  assert.equal(row.reason,'storage_quota_exceeded');
  assert.ok(f.requests.some(([url])=>url.endsWith('/upload-abort')));
  assert.deepEqual(calls.splice(0),paths.slice(1));
  const before=f.requests.length;
  await api.sync();
  assert.equal(f.requests.length,before);assert.equal(calls.length,5);
  f.quota(false);now=row.retryAt;
  await api.sync();
  assert.equal((await api.snapshot()).records.book.status,'stored');
});

test('only explicit per-file denials release a slot, including checks of a previously stored file',async()=>{
  for(const [status,error,denied] of [
    [403,'pdf_record_required',true],[403,'pdf_storage_not_entitled',true],
    [429,'storage_quota_exceeded',false],[500,'storage_quota_exceeded',false]
  ]){
    const f=await setup(),paths=await appendConfirmed(f,5),calls=[];
    const api=createPdfStorage(f.browser,async url=>{
      calls.push(url);
      return url===f.path?Response.json({error},{status}):Response.json({status:'stored'});
    });
    await api.configure(settings);
    f.data[PDF_STORAGE_KEY].records.book={status:'stored',title:book.title,checkedAt:0};
    await api.sync();
    assert.deepEqual(calls,paths.slice(0,denied?6:5),String(status));
    assert.equal((await api.snapshot()).records.book.status,'stored');
    calls.length=0;await api.sync();assert.ok(!calls.includes(f.path));
  }
});

for(const stored of [false,true])test('a sixth temporary failure releases a slot for '+(stored?'stored':'new')+' PDFs',async t=>{
  const f=await setup(),paths=await appendConfirmed(f,5);
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  f.data[ACCOUNT_KEY].expiresAt=now+86400000;
  const calls=[],api=createPdfStorage(f.browser,async url=>{
    calls.push(url);
    return url===paths[5]?Response.json({status:'stored'}):new Response(null,{status:500});
  });
  await api.configure(settings);
  if(stored)for(const b of f.data.books)f.data[PDF_STORAGE_KEY].records[b.id]={status:'stored',title:b.title,checkedAt:0};
  for(let attempt=1;attempt<=6;attempt++){
    await api.sync();
    const row=(await api.snapshot()).records.book;
    assert.equal(row.status,stored?'stored':'error');
    assert.equal(row.attempts,attempt);
    if(attempt<6){
      assert.deepEqual(calls.splice(0),paths.slice(0,5));
      await api.sync();assert.deepEqual(calls,[]);
      now=row.retryAt;
    }
  }
  assert.deepEqual(calls,paths);
  calls.length=0;await api.sync();assert.deepEqual(calls,[paths[5]]);
});

test('a prior exhausted quota refusal can recover after storage is freed without an upgrade',async t=>{
  const f=await setup();await f.api.configure(settings);
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  f.data[ACCOUNT_KEY].expiresAt=now+86400000;
  f.data[PDF_STORAGE_KEY].records.book={status:'error',title:book.title,source:'online_pdf',
    reason:'storage_quota_exceeded',attempts:6,checkedAt:now,retryAt:Number.MAX_SAFE_INTEGER};
  await f.api.sync();
  assert.equal(f.requests.length,0);
  now+=1800000;await f.api.sync();
  assert.equal((await f.api.snapshot()).records.book.status,'stored');
});

test('manual retry drained during another transfer is not automatically processed twice',async()=>{
  const f=await setup(),paths=await appendConfirmed(f,1);
  const calls=[],api=createPdfStorage(f.browser,async url=>{
    calls.push(url);
    if(url===f.path)assert.equal((await api.retry('ready-1')).accepted,true);
    return Response.json({status:'stored'});
  });
  await api.configure(settings);
  f.data[PDF_STORAGE_KEY].records['ready-1']={status:'error',reason:'storage_quota_exceeded',retryAt:0,attempts:1,checkedAt:1,title:book.title};
  await api.sync();
  assert.deepEqual(calls,paths);
});

test('explicit quota refusals cannot starve a confirmed online or local archive',async()=>{
  const local={...book,type:'local',url:'file:///private/book.pdf',cloudLocalId:crypto.randomUUID()};
  for(const target of [book,local]){
    const f=await setup(target);
    // Local copies can share a file path but have distinct catalog identities.
    const waiting=Array.from({length:5},(_,i)=>target===local
      ?{...local,id:'pending-'+i,cloudLocalId:crypto.randomUUID()}
      :{...book,id:'pending-'+i,url:'https://example.test/pending-'+i+'.pdf'});
    f.data.books.unshift(...waiting);
    for(const item of waiting){
      const key=await libraryKey(userId,target===local
        ?{source:'local_pdf',local_id:item.cloudLocalId}:{source:'online_pdf',url:item.url});
      rejectAddition(f.data[LIBRARY_KEY],item,key);
    }
    const removed=await libraryKey(userId,target===local
      ?{source:'local_pdf',local_id:waiting[0].cloudLocalId}
      :{source:'online_pdf',url:waiting[0].url});
    f.data[LIBRARY_KEY].known[removed]={payload:null};
    await f.api.configure({...settings,sync_local_pdfs:true});
    await f.api.sync();
    const {records}=await f.api.snapshot();
    assert.equal(records[target.id]?.status,'stored');
    assert.deepEqual(Object.keys(records),[target.id]);
    assert.equal(f.requests.filter(r=>r[1]==='PUT').length,1);
  }
});

test('a rejected backlog consumes no identity hashes or slots in the five-book rotation',async t=>{
  const f=await setup();
  f.data[ACCOUNT_KEY].scope='fixture';
  const waiting=Array.from({length:1000},(_,i)=>({...book,id:'pending-'+i,url:'https://example.test/pending-'+i+'.pdf'}));
  for(const item of waiting)rejectAddition(f.data[LIBRARY_KEY],item,await libraryKey(userId,{...payload,url:item.url}));
  f.data.books.unshift(...waiting);
  await appendConfirmed(f,5);
  const calls=[],api=createPdfStorage(f.browser,async url=>{calls.push(url);return Response.json({status:'stored'});});
  await api.configure(settings);
  const digest=t.mock.method(crypto.subtle,'digest');
  await api.sync();
  assert.equal(calls.length,5);
  assert.ok(digest.mock.callCount()<=5);
  assert.deepEqual(Object.keys((await api.snapshot()).records),['book','ready-1','ready-2','ready-3','ready-4']);
  await api.sync();
  assert.equal(calls.length,10);
  assert.equal((await api.snapshot()).records['ready-5'].status,'stored');
});

test('a queued archive rechecks its catalog and account after selection',async()=>{
  for(const revoke of ['catalog','account','source']){
    const f=await setup(),next={...book,id:'next',url:'https://example.test/next.pdf'};
    const confirmed={...payload,url:next.url},key=await libraryKey(userId,confirmed);
    f.data.books.push(next);f.data[LIBRARY_KEY].known[key]={payload:confirmed};
    const calls=[],api=createPdfStorage(f.browser,async url=>{
      calls.push(url);
      if(revoke==='catalog')delete f.data[LIBRARY_KEY].known[key];
      if(revoke==='account')f.data[ACCOUNT_KEY].token='b'.repeat(43);
      if(revoke==='source')next.url='https://example.test/changed.pdf';
      return Response.json({status:'stored'});
    });
    await api.configure(settings);await api.sync();
    assert.deepEqual(calls,[f.path]);
  }
});

test('missing content permission stays unsynced; invalid PDF reports an error and is never uploaded',async()=>{
  const a=await setup();a.deny();await a.api.configure(settings);await a.api.sync();
  assert.equal((await a.api.snapshot()).records.book.status,'missing');
  assert.equal(a.requests.length,1);
  const b=await setup();b.fail();await b.api.configure(settings);await b.api.sync();
  assert.equal((await b.api.snapshot()).records.book.status,'error');
  assert.equal(b.requests.some(r=>r[1]==='PUT'),false);
  const count=b.requests.filter(r=>r[0]===book.url).length;await b.api.sync();assert.equal(b.requests.filter(r=>r[0]===book.url).length,count);
});
test('cloud icon states use the canonical solid silhouette and accessible status marks',()=>{
  const {document}=new JSDOM('').window;
  for(const status of ['missing','stored','error','uploading']){
    const icon=createPdfCloudIcon(document,book,{status,title:book.title},s=>s);
    assert.equal(icon.dataset.status,status);assert.ok(icon.getAttribute('aria-label'));assert.ok(icon.title);
    const svg=icon.querySelector('svg');
    assert.equal(svg.getAttribute('aria-hidden'),'true');
    const cloud=svg.querySelector('.cloud-silhouette');
    assert.equal(cloud.getAttribute('d'),'M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z');
    assert.equal(cloud.getAttribute('fill'),'currentColor');
    assert.ok(svg.querySelector('.cloud-check'));
    assert.ok(svg.querySelector('.cloud-spinner'));
    assert.ok(svg.querySelector('.cloud-error'));
  }
  for(const local of [
    {...book,type:'local',url:'file:///book.pdf'},
    {...book,type:'local',url:'file:///book.pdf',cloudLocalId:crypto.randomUUID()},
    {...book,type:'local',url:'',cloudLocalId:crypto.randomUUID()}
  ]){
    assert.equal(createPdfCloudIcon(document,local,undefined).dataset.status,'missing');
    for(const status of ['missing','stored','error','uploading']){
      assert.equal(createPdfCloudIcon(document,local,{status,title:local.title}).dataset.status,status);
    }
  }
  assert.equal(createPdfCloudIcon(document,{...book,type:'local',tracked:false},null),null);
  assert.equal(createPdfCloudIcon(document,{...book,kind:'web'},null),null);
});
test('online PDF cloud status precedes the URL, with the complete URL retained for hover',()=>{
  const {document}=new JSDOM('').window;
  const longBook={...book,url:'https://example.test/'+ 'a'.repeat(2000)+'.pdf'};
  for(const status of ['missing','stored','error','uploading']){
    const group=createRecordUrlGroup(document,longBook,{status,title:longBook.title});
    assert.equal(group.firstElementChild.className,'pdf-cloud-icon');
    assert.equal(group.firstElementChild.dataset.status,status);
    assert.equal(group.lastElementChild.className,'file-origin');
    assert.equal(group.lastElementChild.textContent,longBook.url);
    assert.equal(group.lastElementChild.title,longBook.url);
  }
  const local={...longBook,type:'local',url:'file:///Users/example/'+ 'a'.repeat(2000)+'.pdf'};
  for(const entry of [undefined,...['missing','stored','error','uploading'].map(status=>({status,title:local.title}))]){
    const group=createRecordUrlGroup(document,local,entry);
    assert.equal(group.firstElementChild.className,'pdf-cloud-icon');
    assert.equal(group.firstElementChild.dataset.status,entry?.status||'missing');
    assert.equal(group.lastElementChild.textContent,local.url);
    assert.equal(group.lastElementChild.title,local.url);
  }
  for(const other of [{...book,kind:'web'},{...book,type:'local',tracked:false}]){
    const group=createRecordUrlGroup(document,other,null);
    assert.equal(group.children.length,1);
    assert.equal(group.firstElementChild.className,'file-origin');
  }
});

test('reading a cloud copy updates the original progress key without saving its signed URL',async()=>{
  const {api,data}=await setup();await api.configure({...settings,online_pdf_preference:'cloud'});
  const {url}=await api.open(book);
  assert.ok(!findTrackedRecord(data.books,url+'#page=7'));
  assert.equal(describeRecordUrl(url,'pdf'),null);
  const next=readerProgress(data.books[0],7,900);
  assert.equal(next.url,book.url);
  assert.equal(next.progress.page,7);
  assert.equal(await recordKey(userId,next),await recordKey(userId,book));
  assert.doesNotMatch(JSON.stringify(data),/X-Amz-Signature/);
});

test('a delayed Reader observation cannot roll back a more recent cloud page',()=>{
  const previous={...book,progress:{version:2,page:90,updatedAt:100,operationAt:100}};
  assert.equal(readerProgress(previous,12,50),previous);
  const next=readerProgress(previous,88,110);
  assert.deepEqual(next.progress,{version:2,page:88,updatedAt:110,operationAt:110});
});

test('large PDFs transfer directly in bounded 8 MiB parts; never through the Worker',async()=>{
  const f=await setup();const size=33*1024*1024+17;f.large(size);await f.api.configure(settings);await f.api.sync();
  assert.equal((await f.api.snapshot()).records.book.status,'stored');
  assert.deepEqual(f.parts,[8,8,8,8,1].map((n,i)=>n*1024*1024+(i===4?17:0)));
  assert.ok(f.requests.filter(r=>r[1]==='PUT').every(r=>r[0].includes('.r2.cloudflarestorage.com')&&!r[2]));
});

test('files larger than 1 GiB are rejected before upload and not repeatedly downloaded',async()=>{
  const f=await setup();f.oversize();await f.api.configure(settings);await f.api.sync();
  const state=(await f.api.snapshot()).records.book;assert.equal(state.reason,'too_large');assert.equal(f.parts.length,0);
  await f.api.sync();assert.equal(f.requests.filter(r=>r[0]===book.url).length,1);
});

test('failed cloud manual retry bypasses backoff and coalesces repeated clicks with an active transfer',async()=>{
  const f=await setup();f.fail();await f.api.configure(settings);await f.api.sync();
  assert.equal((await f.api.snapshot()).records.book.status,'error');
  f.recover();
  let release;f.hold(new Promise(r=>release=r));
  assert.equal((await f.api.retry(book.id)).accepted,true);
  assert.equal((await f.api.retry(book.id)).accepted,false);
  assert.equal((await f.api.snapshot()).records.book.status,'uploading');
  release();await f.api.sync();
  assert.equal((await f.api.snapshot()).records.book.status,'stored');
  assert.equal(f.requests.filter(r=>r[0]===book.url).length,2);
  assert.equal((await f.api.retry(book.id)).accepted,false);
});
test('only the failed cloud is a keyboard-accessible retry button',async()=>{
  const {document}=new JSDOM('').window;let calls=0;
  const icon=createPdfCloudIcon(document,book,{status:'error',title:book.title},s=>s,()=>{calls++;});
  assert.equal(icon.tagName,'BUTTON');assert.match(icon.title,/重试/);icon.click();assert.equal(calls,1);
  const active=createPdfCloudIcon(document,book,{status:'uploading',title:book.title},s=>s,()=>{calls++;});
  assert.equal(active.dataset.status,'uploading');active.click();assert.equal(calls,1);
});

test('a failed manual retry exposes the yellow error again and can be retried',async()=>{
  const f=await setup();f.fail();await f.api.configure(settings);await f.api.sync();
  assert.equal((await f.api.retry(book.id)).accepted,true);await f.api.sync();
  assert.equal((await f.api.snapshot()).records.book.status,'error');
  assert.equal((await f.api.retry(book.id)).accepted,true);await f.api.sync();
  assert.equal((await f.api.snapshot()).records.book.status,'error');
  assert.equal(f.requests.filter(r=>r[0]===book.url).length,3);
});

test('every new cloud reader requests a fresh signed URL; preference and login are checked',async()=>{
 const f=await setup();await f.api.configure({...settings,online_pdf_preference:'cloud'});
 const count=()=>f.requests.filter(r=>r[0].endsWith('/open-direct')).length;
 const first=await f.api.open(book);assert.ok(first);assert.equal(count(),1);
 assert.deepEqual(await f.api.open(book),first);assert.equal(count(),2);
 await f.api.open({...book,title:'Renamed'});assert.equal(count(),3);
 await f.api.configure({...settings,online_pdf_preference:'source'});assert.equal(await f.api.open(book),null);
 await f.api.configure({...settings,online_pdf_preference:'cloud'});await f.api.open(book);assert.equal(count(),4);
 f.data[ACCOUNT_KEY]={token:'b'.repeat(43),expiresAt:Date.now()+100000};assert.equal(await f.api.open(book),null);
});

test('retry changes the icon state to uploading immediately and restores the error on rejection',async()=>{
  const {document}=new JSDOM('').window;
  let reject;
  const icon=createPdfCloudIcon(document,book,{status:'error',title:book.title},s=>s,()=>new Promise((_,r)=>reject=r));
  const svg=icon.firstElementChild;
  icon.click();
  assert.equal(icon.dataset.status,'uploading');
  assert.equal(icon.disabled,true);
  assert.equal(icon.firstElementChild,svg);
  reject(new Error('offline'));
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(icon.dataset.status,'error');
  assert.equal(icon.disabled,false);
  assert.match(icon.title,/重试/);
});

test('local PDF is uploaded only under local opt-in and restored without a local path',async()=>{
  const local={...book,type:'local',url:'file:///private/book.pdf',cloudLocalId:crypto.randomUUID()};
  const {api,data,requests,deny}=await setup(local);
  await api.configure({...settings,store_online_pdfs:false,sync_local_pdfs:false});
  await api.sync();assert.equal(requests.length,0);
  await api.configure({...settings,store_online_pdfs:false,sync_local_pdfs:true});
  await api.sync();assert.equal((await api.snapshot()).records[local.id].status,'stored');
  assert.equal(requests.filter(r=>r[1]==='PUT').length,1);
  assert.ok(requests.filter(r=>r[0]!==local.url).every(r=>!r[0].includes('private')));
  await api.configure({...settings,store_online_pdfs:true,sync_local_pdfs:true});
  assert.equal((await api.snapshot()).records[local.id].status,'stored','online switch must not reset local archive state');
  deny(); // A second device has no local file access.
  data.books=[{...local,url:''}];await api.sync();
  assert.equal((await api.snapshot()).records[local.id].status,'stored');
  assert.equal(requests.filter(r=>r[0]===local.url).length,1);
  assert.match((await api.open({...local,url:''})).url,/r2\.cloudflarestorage\.com/);
  await api.configure({...settings,store_online_pdfs:true,sync_local_pdfs:false});
  assert.equal(await api.open({...local,url:''}),null);
});

test('local archive requires file permission and never reads the file before consent',async()=>{
  const local={...book,type:'local',url:'file:///private/book.pdf',cloudLocalId:crypto.randomUUID()};
  const {api,data,requests,deny}=await setup(local);
  await api.configure({...settings,store_online_pdfs:false,sync_local_pdfs:true});
  data[LIBRARY_KEY].consentRequired=true;await api.sync();
  assert.equal(requests.length,0);
  data[LIBRARY_KEY].consentRequired=false;deny();await api.sync();
  assert.equal((await api.snapshot()).records[local.id].status,'missing');
  assert.equal((await api.snapshot()).records[local.id].reason,'local_file_permission_required');
  assert.equal(requests.filter(r=>r[0]===local.url||r[1]==='PUT').length,0);
});

test('restored worker resumes local upload with scoped persisted settings before next settings refresh',async()=>{
  const local={...book,type:'local',url:'file:///private/book.pdf',cloudLocalId:crypto.randomUUID()};
  const f=await setup(local);
  await f.api.configure({...settings,store_online_pdfs:false,sync_local_pdfs:true});
  const restarted=createPdfStorage(f.browser,f.fetcher);
  await restarted.sync();
  assert.equal((await restarted.snapshot()).records[local.id]?.status,'stored');
  assert.equal(f.requests.filter(r=>r[0]===local.url).length,1);
});

test('checking unchanged storage after worker restart does not rewrite configuration',async()=>{
  const f=await setup();
  await f.api.configure(settings);await f.api.sync();
  const before=structuredClone(f.data[PDF_STORAGE_KEY]);
  f.writes.length=0;
  const restarted=createPdfStorage(f.browser,f.fetcher);
  await restarted.configure(settings);
  assert.deepEqual(f.data[PDF_STORAGE_KEY],before);
  assert.equal(f.writes.filter(keys=>keys.includes(PDF_STORAGE_KEY)).length,0);
});

test('storage capacity exhaustion is preserved as a distinct retryable reason',async()=>{
 const s=await setup();s.quota(true);await s.api.configure(settings);await s.api.sync();
 const status=(await s.api.snapshot()).records.book;
 assert.equal(status.reason,'storage_quota_exceeded');
 assert.equal(status.status,'error');
 assert.equal(s.requests.filter(r=>r[1]==='PUT').length,0);
 assert.equal(s.data.books[0].id,book.id);
 assert.ok(s.requests.some(r=>r[0].endsWith('/upload-abort')));
 s.quota(false);await s.api.retry(book.id);
 for(let i=0;i<100&&(await s.api.snapshot()).records.book.status!=='stored';i++)await new Promise(r=>setTimeout(r,10));
 assert.equal((await s.api.snapshot()).records.book.status,'stored');
});

test('unrelated settings fields do not reset stored PDF status or introduce retired headers',async()=>{
  const {api,requests}=await setup();
  await api.configure(settings);await api.sync();
  assert.equal((await api.snapshot()).records.book.status,'stored');
  await api.configure({...settings,dataset_epoch:crypto.randomUUID()});
  assert.equal((await api.snapshot()).records.book.status,'stored');
  await api.sync();
  assert.ok(requests.every(r=>r[3]===undefined));
});

test('capacity increase rearms exhausted quota retries but preserves ordinary errors',async()=>{
  const {api,data,quota,requests}=await setup();
  const plus={...settings,entitlement_limits:{synced_records:1000,storage_bytes:20_000_000_000}};
  await api.configure(plus);quota(true);await api.sync();
  const saved=data[PDF_STORAGE_KEY];assert.equal(saved.records.book.reason,'storage_quota_exceeded');
  saved.records.book={...saved.records.book,attempts:6,retryAt:Number.MAX_SAFE_INTEGER};
  saved.records.other={source:'online_pdf',status:'error',reason:'invalid_pdf',attempts:6,retryAt:Number.MAX_SAFE_INTEGER};
  quota(false);await api.configure(plus);await api.sync();assert.equal(data[PDF_STORAGE_KEY].records.book.status,'error');
  await api.configure({...plus,entitlement_limits:{synced_records:null,storage_bytes:100_000_000_000}});
  assert.equal(data[PDF_STORAGE_KEY].records.other.retryAt,Number.MAX_SAFE_INTEGER);
  await api.sync();assert.equal(data[PDF_STORAGE_KEY].records.book.status,'stored');
  await api.sync();assert.equal(requests.filter(r=>r[1]==='PUT').length,1);
});

test('account clear fences in-flight PDF work and never forwards its version to a source or signed R2 URL',async()=>{
  const f=await setup();
  const generation=version=>({...settings,reading_reset:{version,cleared_at:Date.now(),clearing:false}});
  await f.api.configure(generation(3));
  let release;
  f.hold(new Promise(resolve=>{release=resolve;}));
  const first=f.api.sync();
  try{
    for(let i=0;i<100&&!f.requests.some(r=>r[0]===book.url);i++)await new Promise(r=>setTimeout(r,5));
    assert.ok(f.requests.some(r=>r[0]===book.url));
    await f.api.invalidateForReset();
    await f.api.configure(generation(4));
  }finally{release();}
  await first;
  assert.equal(f.requests.filter(r=>r[1]==='PUT').length,0);
  assert.equal(f.requests.find(r=>r[0].endsWith('/upload-abort'))[4],'3');
  assert.deepEqual((await f.api.snapshot()).records,{});
  f.requests.length=0;
  await createPdfStorage(f.browser,f.fetcher).sync();
  assert.equal(f.requests.filter(r=>r[1]==='PUT').length,1);
  for(const r of f.requests)assert.equal(r[4],r[0].startsWith(f.path)?'4':undefined);
});


// The actual recorded provider owns the read route; the selected default is
// only relevant to new uploads. Never permit a signed control URL to escape
// the authenticated record or become a separately enrolled record.
test('external PDF read tickets work with any default, including cloud-only local records and covers',async()=>{
  const f=await setup();f.stored(true);
  const ticket=f.path+'/content?ticket=eyJhbGciOiJIUzI1NiJ9.e30.c2ln';
  await f.api.configure({...settings,pdf_storage_provider:'google_drive',online_pdf_preference:'cloud'});
  assert.match((await f.api.open(book))?.url,/r2\.cloudflarestorage\.com/,'historical R2 remains readable under external default');
  f.openUrl(ticket);
  for(const provider of ['orna_cloud','google_drive','dropbox']){
    await f.api.configure({...settings,pdf_storage_provider:provider,online_pdf_preference:'cloud'});
    await f.api.sync();
    const source=await f.api.open(book);
    assert.equal(source?.url,ticket);assert.equal((await f.api.open(book,{forCover:true}))?.url,ticket);
    assert.equal(describeRecordUrl(ticket,'pdf'),null);
    assert.ok(!findTrackedRecord(f.data.books,ticket+'#page=7'));
    assert.doesNotMatch(JSON.stringify(f.data),/eyJhbGciOiJIUzI1NiJ9/);
  }
  const restored={...book,type:'local',url:'',cloudLocalId:crypto.randomUUID()};
  const local=await setup(restored);local.stored(true);local.openUrl(local.path+'/content?ticket=eyJhbGciOiJIUzI1NiJ9.e30.c2ln');
  await local.api.configure({...settings,sync_local_pdfs:true,pdf_storage_provider:'orna_cloud'});
  await local.api.sync();assert.equal((await local.api.open(restored))?.url,local.path+'/content?ticket=eyJhbGciOiJIUzI1NiJ9.e30.c2ln');
});
test('external ticket is bound to the exact server origin and record; account changes discard it',async()=>{
  const f=await setup();f.stored(true);
  await f.api.configure({...settings,online_pdf_preference:'cloud'});
  const ticket=f.path+'/content?ticket=eyJhbGciOiJIUzI1NiJ9.e30.c2ln';
  for(const bad of [ticket.replace(f.key,'a'.repeat(43)),ticket.replace('swordlab.dev','swordlab.dev.evil.test'),ticket.replace('https:','http:'),ticket.replace('https://','https://user:pass@'),ticket+'&ticket=x',ticket+'&uploadId=x',ticket+'#page=3',f.path+'/content?ticket=',f.path+'/content?ticket=not-a-jwt',f.path+'/content?ticket='+('a'.repeat(2049))+'.b.c']){
    f.openUrl(bad);assert.equal(await f.api.open(book),null,bad.slice(0,120));
  }
  f.openUrl(ticket);f.openHook(()=>{f.data[ACCOUNT_KEY]={token:'b'.repeat(43),expiresAt:Date.now()+100000};});
  assert.equal(await f.api.open(book),null);
});
test('unsupported external upload defaults never fall back to R2, including restored service workers',async()=>{
  for(const provider of ['google_drive','dropbox','future_provider',null]){
    const f=await setup();await f.api.configure({...settings,pdf_storage_provider:provider});
    const restarted=createPdfStorage(f.browser,f.fetcher);await restarted.sync();
    assert.equal((await restarted.snapshot()).records.book.reason,'pdf_provider_unavailable');
    assert.equal(f.requests.some(r=>r[0]===book.url||r[0].endsWith('/upload-start')||r[1]==='PUT'),false);
    await restarted.configure({...settings,pdf_storage_provider:'orna_cloud'});await restarted.sync();
    assert.equal((await restarted.snapshot()).records.book.status,'stored');
  }
});


test('authoritative external read failures override stored status without reuploading; transient failures do not',async t=>{
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const {document}=new JSDOM('').window;
  const failures={pdf_provider_authorization_required:'PDF 存储授权失效，请在控制台重新授权后重试',pdf_provider_unavailable:'PDF 存储服务暂不可用，请检查控制台设置后重试',pdf_missing:'云端 PDF 已丢失或发生变化，请检查存储服务后重试',drive_object_changed:'云端 PDF 已丢失或发生变化，请检查存储服务后重试',pdf_storage_not_entitled:'PDF 云存储权益不足，请检查套餐后重试'};
  for(const [code,label] of Object.entries(failures)){
    const f=await setup();f.stored(true);await f.api.configure({...settings,pdf_storage_provider:'google_drive',online_pdf_preference:'cloud'});await f.api.sync();
    f.statusError('storage_connection_busy');await f.api.sync();assert.equal((await f.api.snapshot()).records.book.status,'stored');
    f.statusError(code);f.openError(code);
    const count=f.requests.length;
    await f.api.sync();assert.equal(f.requests.length,count,'no status probe during backoff');
    now=(await f.api.snapshot()).records.book.retryAt;
    f.data[ACCOUNT_KEY].expiresAt=now+86400000;
    await f.api.sync();const entry=(await f.api.snapshot()).records.book;
    assert.equal(entry.status,code==='pdf_storage_not_entitled'?'stored':'error');assert.equal(entry.reason,code);
    assert.equal(createPdfCloudIcon(document,book,entry).title,label);
    assert.equal(await f.api.open(book),null);assert.equal(f.requests.some(r=>r[0].endsWith('/upload-start')||r[1]==='PUT'),false);
    assert.equal(pdfStorageUiChanged({oldValue:{records:{book:{...entry,reason:'network_error'}}},newValue:{records:{book:entry}}}),true);
  }
});

test('external authorization refusal frees a slot but a 503 with the same code reserves it',async()=>{
  for(const status of [409,503]){
    const f=await setup(),paths=await appendConfirmed(f,5),calls=[];
    const api=createPdfStorage(f.browser,async url=>{
      calls.push(url);
      if(url===f.path)return Response.json({error:'pdf_provider_authorization_required'},{status});
      return Response.json({status:'stored'});
    });
    await api.configure({...settings,pdf_storage_provider:'google_drive'});
    await api.sync();
    assert.deepEqual(calls,paths.slice(0,status===409?6:5));
  }
});

test('a stored PDF with a denied entitlement can be retried after access returns',async()=>{
  const f=await setup();f.stored(true);await f.api.configure(settings);await f.api.sync();
  f.statusError('pdf_storage_not_entitled');await f.api.sync();
  assert.equal((await f.api.snapshot()).records.book.status,'stored');
  f.statusError(null);
  assert.equal((await f.api.retry(book.id)).accepted,true);
  await f.api.sync();
  const row=(await f.api.snapshot()).records.book;
  assert.equal(row.status,'stored');assert.equal(row.reason,undefined);
  assert.equal(f.requests.some(r=>r[1]==='PUT'),false);
});

test('only an opaque server version travels with a freshly authorized cloud download',async()=>{
  const f=await setup();
  await f.api.configure({...settings,online_pdf_preference:'cloud'});
  const version='x'.repeat(42)+'A';
  f.cacheVersion(version);
  assert.equal((await f.api.open(book)).cacheVersion,version);
  for(const malformed of [undefined,null,{},version.slice(1),'https://signed.test/?ticket=do-not-store']){
    f.cacheVersion(malformed);
    const source=await f.api.open(book);
    assert.ok(source.url);
    assert.equal(source.cacheVersion,undefined);
  }
});
