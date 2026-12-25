import test from 'node:test';
import assert from 'node:assert/strict';
import {createCloudPdfMetadata} from '../src/cloud-pdf-metadata.mjs';
import {libraryKey,LIBRARY_KEY} from '../src/cloud-library.mjs';
import {ACCOUNT_KEY} from '../src/account-client.mjs';
import {fixtureStorage} from './record-storage-fixture.mjs';

test('backfills existing cached PDF metadata independently of archive flags; restores cover only with account match',async()=>{
  const userId='fixture',id=crypto.randomUUID(),coverId=crypto.randomUUID();
  const book={id,tracked:true,kind:'pdf',type:'local',url:'file:///private/a.pdf',cloudLocalId:id,pdfMetadata:{url:'file:///private/a.pdf',pageCount:400}};
  const p={kind:'record',source:'local_pdf',local_id:id,url:book.url};
  const key=await libraryKey(userId,p);
  const data={books:[book],coverStatuses:{[id]:{state:'ready'}},[ACCOUNT_KEY]:{token:'a'.repeat(43),expiresAt:Date.now()+1e6},
    ornaCloudProgressV1:{userId,mode:'orna_cloud',settingsScope:'scope',localEnabled:false},
    [LIBRARY_KEY]:{userId,mode:'orna_cloud',consentRequired:false,metadataSupported:true,known:{[key]:{payload:p,mutation_id:crypto.randomUUID()}}}};
  const jpeg=new Blob([new Uint8Array([255,216,255,217])],{type:'image/jpeg'}),calls=[],writes=[];
  const cache={getCoverBlob:async()=>jpeg,putCover:async(id,blob)=>writes.push({id,size:blob.size})};
  const api=createCloudPdfMetadata({storage:{local:fixtureStorage(data)}},async(url,options)=>{
    calls.push({url,method:options.method,body:options.body&&JSON.parse(options.body)});
    if(url.endsWith('/cover'))return new Response(jpeg,{headers:{'Content-Type':'image/jpeg'}});
    return Response.json({page_count:400,cover_id:coverId});
  },{getScope:async()=>'scope',cache});
  await api.sync();await api.sync();
  assert.deepEqual(calls,[{url:'https://swordlab.dev/api/orna/v1/pdf-metadata/'+key,method:'POST',body:{page_count:400,cover:'/9j/2Q=='}}]);
  data.books[0].cloudPdfMetadata={userId,pageCount:400,coverId};
  assert.equal(await api.restoreCover(data.books[0]),true);
  assert.deepEqual(writes,[{id,size:4}]);
  data.ornaCloudProgressV1.settingsScope='other';
  assert.equal(await api.restoreCover(data.books[0]),false);
  assert.equal(calls.length,2);
});

test('metadata requests depend on account and settings scope, not obsolete epochs',async()=>{
  const userId='fixture',id=crypto.randomUUID(),epoch=crypto.randomUUID();
  const book={id,tracked:true,kind:'pdf',type:'local',url:'file:///private/a.pdf',cloudLocalId:id,pdfMetadata:{url:'file:///private/a.pdf',pageCount:40}};
  const p={kind:'record',source:'local_pdf',local_id:id,url:book.url},key=await libraryKey(userId,p);
  const data={books:[book],[ACCOUNT_KEY]:{token:'a'.repeat(43),expiresAt:Date.now()+1e6},
    ornaCloudProgressV1:{userId,mode:'orna_cloud',settingsScope:'scope',datasetEpoch:epoch},
    [LIBRARY_KEY]:{userId,mode:'orna_cloud',metadataSupported:true,known:{[key]:{payload:p,mutation_id:crypto.randomUUID()}}}};
  const calls=[];
  const api=createCloudPdfMetadata({storage:{local:fixtureStorage(data)}},async(url,options)=>{
    calls.push(options.headers['X-Orna-Dataset-Epoch']);
    return Response.json({page_count:40,cover_id:null});
  },{getScope:async()=>'scope',cache:{getCoverBlob:async()=>null}});
  await api.sync();assert.deepEqual(calls,[undefined]);
  data.ornaCloudProgressV1.settingsScope='different';
  await api.sync();assert.deepEqual(calls,[undefined]);
});

async function metadataFixture(n){
  const userId='fixture',mode='orna_cloud',known={},books=[],keys=[],reads=[],calls=[];
  for(let i=0;i<n;i++){
    const url='https://example.test/'+i+'.pdf',payload={kind:'record',source:'online_pdf',url};
    const key=await libraryKey(userId,payload);
    keys.push(key);
    books.push({id:crypto.randomUUID(),kind:'pdf',type:'online',tracked:true,url});
    known[key]={payload,mutation_id:crypto.randomUUID(),pdf_metadata:{page_count:42,cover_id:crypto.randomUUID()}};
  }
  const data={books,coverStatuses:{},[ACCOUNT_KEY]:{token:'a'.repeat(43),expiresAt:Date.now()+1e6},
    ornaCloudProgressV1:{userId,mode,settingsScope:'scope'},[LIBRARY_KEY]:{userId,mode,metadataSupported:true,known}};
  const storage=fixtureStorage(data,{onRead:batch=>reads.push(...batch)});
  const api=createCloudPdfMetadata({storage:{local:storage}},async(url,opts)=>{
    const body=JSON.parse(opts.body);
    calls.push({key:url.split('/').at(-1),body});
    return Response.json({page_count:body.page_count,cover_id:null});
  },{getScope:async()=>'scope'});
  return {api,data,books,known,keys,reads,calls,storage};
}

test('complete catalog skips local records, cover statuses, per-book keys and requests',async t=>{
  const {api,known,reads,calls}=await metadataFixture(50);
  known.deleted={payload:null};known.web={payload:{kind:'record',source:'web'}};
  known.category={payload:{kind:'category'}};
  const digest=t.mock.method(crypto.subtle,'digest');
  await api.sync();
  assert.deepEqual(reads,[ACCOUNT_KEY,LIBRARY_KEY,'ornaCloudProgressV1']);
  assert.equal(digest.mock.callCount(),0);
  assert.equal(calls.length,0);
});

test('missing counts with no local data cost one catalog read, and a single upload only checks its own key',async t=>{
  const {api,books,known,keys,reads,calls}=await metadataFixture(50);
  for(const key of keys)known[key].pdf_metadata.page_count=null;
  const digest=t.mock.method(crypto.subtle,'digest');
  await api.sync();
  assert.equal(reads.filter(k=>k===LIBRARY_KEY).length,1);
  assert.equal(digest.mock.callCount(),0);
  assert.equal(calls.length,0);
  reads.length=0;
  books.at(-1).progress={pageCount:123};
  await api.sync();
  assert.deepEqual(calls,[{key:keys.at(-1),body:{page_count:123}}]);
  assert.equal(reads.filter(k=>k===LIBRARY_KEY).length,3);
  assert.equal(digest.mock.callCount(),1);
});

test('backfill preserves the ten-upload limit and scopes acknowledgments to each mutation',async()=>{
  const {api,books,known,keys,calls,reads}=await metadataFixture(12);
  for(const key of keys)known[key].pdf_metadata.page_count=null;
  for(const book of books)book.progress={pageCount:42};
  await api.sync();
  assert.deepEqual(calls.map(c=>c.key),keys.slice(0,10));
  await api.sync();
  assert.deepEqual(calls.map(c=>c.key),keys);
  reads.length=0;
  await api.sync();
  assert.ok(!reads.includes('coverStatuses'));
  known[keys[0]].mutation_id=crypto.randomUUID();
  await api.sync();
  assert.deepEqual(calls.map(c=>c.key),[...keys,keys[0]]);
});

test('a reset during the local snapshot blocks cover jobs and a credential change during upload blocks acknowledgments',async()=>{
  const {data,books,known,keys,storage}=await metadataFixture(2);
  for(const key of keys)known[key].pdf_metadata=null;
  data.coverStatuses[books[0].id]={state:'ready'};
  let jobs=0,uploads=0;
  const token=data[ACCOUNT_KEY].token;
  const api=createCloudPdfMetadata({storage:{local:storage}},async()=>{
    if(++uploads===1)data[ACCOUNT_KEY].token='b'.repeat(43);
    return Response.json({page_count:42,cover_id:crypto.randomUUID()});
  },{getScope:async()=>'scope',onMissingCount:()=>jobs++,cache:{getCoverBlob:async()=>{jobs++;return null;}}});
  storage.readSnapshot=async()=>{
    data.ornaCloudProgressV1.readingReset={version:2};
    return {books,coverStatuses:data.coverStatuses};
  };
  await api.sync();
  assert.equal(jobs,0);
  assert.equal(uploads,0);
  data.coverStatuses={};
  for(const book of books)book.progress={pageCount:42};
  await api.sync();
  assert.equal(uploads,1);
  data[ACCOUNT_KEY].token=token;
  await api.sync();
  assert.equal(uploads,3);
});

test('a mismatched catalog key or re-linked local PDF cannot post stale metadata',async()=>{
  const {api,data,books,known,keys,storage,calls}=await metadataFixture(2);
  const localId=crypto.randomUUID();
  const local={kind:'record',source:'local_pdf',local_id:localId,url:'file:///private/a.pdf'};
  const key=await libraryKey('fixture',local);
  known[key]={payload:local,mutation_id:crypto.randomUUID()};
  known[keys[0]].payload.url=books[1].url;
  known[keys[0]].pdf_metadata.page_count=null;
  books[1].progress={pageCount:42};
  books.push({id:'local',kind:'pdf',type:'local',tracked:true,url:local.url,cloudLocalId:localId,progress:{pageCount:88}});
  storage.readSnapshot=async()=>{
    const snapshot=structuredClone(books);
    data.books.at(-1).cloudLocalId=crypto.randomUUID();
    return {books:snapshot};
  };
  await api.sync();
  assert.deepEqual(calls,[]);
});

test('missing cached covers and stale renderers do not reload the whole catalog for each PDF',async()=>{
  const {books,known,keys,data,reads,storage}=await metadataFixture(20);
  for(const key of keys)known[key].pdf_metadata=null;
  for(const book of books)data.coverStatuses[book.id]={state:'ready',rendererVersion:1};
  const renders=[],cacheReads=[],calls=[];
  const api=createCloudPdfMetadata({storage:{local:storage}},async url=>calls.push(url),{
    getScope:async()=>'scope',onMissingCount:book=>renders.push(book.id),
    cache:{getCoverBlob:async id=>{cacheReads.push(id);return null;}}
  });
  await api.sync();
  assert.deepEqual(renders,books.map(b=>b.id));
  assert.deepEqual(cacheReads,renders);
  assert.equal(calls.length,0);
  assert.ok(reads.filter(k=>k===LIBRARY_KEY).length<=3);
});

test('an upload response parsed after a reset is not acknowledged',async()=>{
  const {books,known,keys,data,storage}=await metadataFixture(1);
  known[keys[0]].pdf_metadata.page_count=null;
  books[0].progress={pageCount:42};
  let uploads=0;
  const api=createCloudPdfMetadata({storage:{local:storage}},async()=>({ok:true,json:async()=>{
    if(++uploads===1)data.ornaCloudProgressV1.readingReset={version:2};
    return {page_count:42,cover_id:null};
  }}),{getScope:async()=>'scope'});
  await api.sync();await api.sync();
  assert.equal(uploads,2);
});

test('clearing skips all local work, and a switch stops the loop immediately after the in-flight request',async t=>{
  const {data,books,known,keys,storage,reads}=await metadataFixture(15);
  for(const key of keys)known[key].pdf_metadata.page_count=null;
  for(const book of books)book.progress={pageCount:42};
  const digest=t.mock.method(crypto.subtle,'digest');
  let uploads=0;
  const api=createCloudPdfMetadata({storage:{local:storage}},async()=>{
    uploads++;data[ACCOUNT_KEY].token='b'.repeat(43);
    return Response.json({page_count:42,cover_id:null});
  },{getScope:async()=>'scope'});
  data.ornaCloudProgressV1.readingReset={version:2,clearing:true};
  await api.sync();
  assert.ok(!reads.includes('coverStatuses'));
  data.ornaCloudProgressV1.readingReset.clearing=false;
  await api.sync();
  assert.equal(uploads,1);
  assert.equal(digest.mock.callCount(),1);
});
