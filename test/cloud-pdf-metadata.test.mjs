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
