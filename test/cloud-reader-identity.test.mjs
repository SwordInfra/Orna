import test from 'node:test';
import assert from 'node:assert/strict';
import {cloudReaderPath,describeRecordUrl,findTrackedRecord} from '../src/core.mjs';
import {recordKey} from '../src/cloud-progress.mjs';
import {directReaderUrl,mimeRecordUrl} from '../src/reader/route.mjs';
import {fixtureStorage} from './record-storage-fixture.mjs';
import {startDomainController} from './worker-controller-fixture.mjs';

const signed='https://'+'a'.repeat(32)+'.r2.cloudflarestorage.com/orna-storage/user/'+'b'.repeat(43)+'/12345678-1234-1234-1234-123456789abc/book.pdf?X-Amz-Signature='+'c'.repeat(64);
const ticket='https://swordlab.dev/api/orna/v1/pdf/'+'b'.repeat(43)+'/content?ticket=temporary';
const book={id:'a',tracked:true,kind:'pdf',type:'online',url:'https://example.test/book.pdf',progress:{version:2,page:8,updatedAt:100}};

test('private download URLs cannot become a record, a MIME identity or a progress key',async()=>{
  for(const url of [ticket,signed,signed.replace('c'.repeat(64),'d'.repeat(64))]){
    assert.ok(cloudReaderPath(url));
    assert.equal(describeRecordUrl(url),null);
    assert.equal(mimeRecordUrl({url},url),null);
    assert.ok(!findTrackedRecord([book],url+'#page=8'));
    assert.equal(await recordKey('account',{...book,url}),null);
  }
  assert.equal(findTrackedRecord([book],book.url+'#page=8'),book);
});

test('the popup resolves only the active direct Reader in its own library session',async t=>{
  const listeners=[];
  let tab;
  const browser={
    runtime:{onMessage:{addListener:fn=>listeners.push(fn)}},
    tabs:{get:async()=>tab,query:async()=>[]},
    storage:{local:fixtureStorage({books:[book],shelves:[{id:'reading',name:'未分类'}]})},
    permissions:{contains:async()=>false},alarms:{create:async()=>{}}
  };
  const controller=startDomainController(browser);
  t.after(()=>controller.dispose());
  await controller.ready;
  const base=browser.runtime.getURL('src/reader/reader.html');
  const direct=directReaderUrl(base,book.id,controller.accessId);
  const resolveTab=async(url,{active=true,expectedUrl=url,pendingUrl}={})=>{
    tab={id:7,url,active,pendingUrl,status:'complete'};
    const response=await new Promise(resolve=>{
      for(const fn of listeners)fn({namespace:'weblibrary',type:'resolve-pdf-reader',tabId:tab.id,expectedUrl},
        {url:browser.runtime.getURL('src/popup.html')},resolve);
    });
    assert.equal(response.ok,true,response.error);
    return response.reader;
  };
  assert.deepEqual(await resolveTab(direct),{bookId:book.id});
  for(const url of [ticket,signed,book.url,directReaderUrl(base,book.id,'other'),directReaderUrl(base,'missing',controller.accessId)]){
    assert.equal(await resolveTab(url),null);
  }
  assert.equal(await resolveTab(direct,{active:false}),null);
  assert.equal(await resolveTab(direct,{expectedUrl:book.url}),null);
  assert.equal(await resolveTab(direct,{pendingUrl:book.url}),null);

  // A valid session can identify the saved record, but an extension route
  // without a cloud grant cannot be used to fetch its public source.
  tab={id:7,url:direct,active:true,status:'complete'};
  const response=await new Promise(resolve=>{
    for(const fn of listeners)fn({namespace:'weblibrary',type:'reader-state'},
      {url:direct,frameId:0,tab},resolve);
  });
  assert.equal(response.ok,false);
  assert.equal(response.downloadUrl,undefined);
});
