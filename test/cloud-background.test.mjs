import {startDomainController} from './worker-controller-fixture.mjs';
import {fixtureStorage} from './record-storage-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {recordKey,CLOUD_KEY} from '../src/cloud-progress.mjs';
import {libraryKey} from '../src/cloud-library.mjs';
import {ACCOUNT_KEY} from '../src/account-client.mjs';

const readerBase=()=>chrome.runtime.getURL('src/reader/reader.html');
async function readerState(url){
  const tab={id:17,url};
  chrome.tabs.get=async id=>{assert.equal(id,tab.id);return tab;};
  const state=await new Promise(resolve=>chrome.runtime.onMessage.emit(
    {namespace:'weblibrary',type:'reader-state',sourceUrl:url},
    {url:readerBase(),frameId:2,tab},resolve));
  assert.equal(state.ok,true,state.error);
  assert.equal(state.tracked,true);
  return state;
}

function event(){
  const listeners=[];
  return {addListener:fn=>listeners.push(fn),emit:(...args)=>listeners.forEach(fn=>fn(...args))};
}
test('continue reading opens the cloud tab before the pull completes and waits for the selected page',async()=>{
  const online={id:'online',tracked:true,kind:'pdf',type:'online',url:'https://example.test/a.pdf',progress:{version:2,page:5,updatedAt:1}};
  const local={...online,id:'local',type:'local',url:'file:///tmp/a.pdf'};
  const data={books:[online,local],shelves:[{id:'reading',name:'未分类'}],[ACCOUNT_KEY]:{user:{id:'user'},token:'a'.repeat(43),expiresAt:Date.now()+100000}};
  const order=[];
  let offline=false,preference='source',signingDelay=0,remotePage=86,remoteRevision=1,mode='orna_cloud',pullGate=null;
  const alarms=new Map();
  const originalFetch=globalThis.fetch;
  const key=await recordKey('user',online);
  const cloudKey=await libraryKey('user',{kind:'record',source:'online_pdf',url:online.url});
  const address='https://swordlab.dev/orna/pdf/'+cloudKey+'.pdf';
  const cloudURL='https://'+'a'.repeat(32)+'.r2.cloudflarestorage.com/orna-storage/user/'+cloudKey+'/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/a.pdf?X-Amz-Signature='+'b'.repeat(64);
  globalThis.fetch=async(url,options)=>{
    if(offline)throw Error('offline');
    order.push(url.split('/').at(-1));
    if(url.endsWith('/settings'))return Response.json({user_id:'user',sync_mode:mode,updated_at:1,store_online_pdfs:true,online_pdf_preference:preference});
    if(url.endsWith('/open-direct')){
      if(pullGate)pullGate.resolve();
      if(signingDelay)await new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>{options.signal.removeEventListener('abort',abort);resolve();},signingDelay);
        const abort=()=>{clearTimeout(timer);reject(options.signal.reason);};
        options.signal.addEventListener('abort',abort,{once:true});
      });
      return Response.json({url:cloudURL});
    }
    if(url.endsWith('/library/list'))return Response.json({error:'library_consent_required'},{status:403});
    if(url.endsWith('/pull')){
      assert.deepEqual(JSON.parse(options.body),{keys:[key]});
      if(pullGate)await Promise.race([pullGate.promise,new Promise((_,reject)=>options.signal.addEventListener('abort',()=>reject(options.signal.reason),{once:true}))]);
      if(mode!=='orna_cloud')return Response.json({error:'sync_mode_inactive'},{status:409});
      return Response.json({records:[{key,page:remotePage,revision:remoteRevision}]});
    }
    assert.fail('unexpected network request '+url);
  };
  globalThis.chrome={
    storage:{local:fixtureStorage(data)},
    permissions:{onAdded:event(),contains:async()=>false},
    extension:{isAllowedFileSchemeAccess:async()=>false},
    alarms:{create:async(name,options)=>alarms.set(name,options),onAlarm:event()},
    runtime:{id:'test',getURL:path=>'chrome-extension://test/'+path,onMessage:event(),onInstalled:event(),onStartup:event()},
    tabs:{onUpdated:event(),onActivated:event(),onRemoved:event(),query:async()=>[],create:async({url})=>{order.push(url);return {id:17,url};}}
  };
  try{
    startDomainController();
    const open=bookId=>new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'weblibrary',type:'open-record',bookId},{},resolve));
    const send=type=>new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'orna-cloud',type},{id:'test',url:'chrome-extension://test/src/library.html'},resolve));
    const refresh=()=>send('sync');
    assert.equal((await send('status')).state,'enabled');
    assert.equal(alarms.get('orna-cloud-settings')?.periodInMinutes,0.5);
    assert.equal(alarms.get('orna-cloud-progress')?.periodInMinutes,2);
    order.length=0;
    chrome.extension.isAllowedFileSchemeAccess=async()=>true;
    data[CLOUD_KEY].settingsCheckedAt=Date.now()-600000;
    assert.equal((await open('online')).ok,true);
    assert.deepEqual(order,['pull',online.url]);
    assert.equal((await readerState(order.at(-1))).page,86);
    assert.equal(data.books[0].progress.page,86);
    order.length=0;
    assert.equal((await open('online')).ok,true);
    assert.deepEqual(order,['pull',online.url]);
    order.length=0;
    assert.equal((await open('local')).ok,true);
    assert.deepEqual(order,[local.url]);
    assert.equal((await readerState(order.at(-1))).page,5);
    order.length=0;offline=true;
    assert.equal((await open('online')).ok,true);
    assert.deepEqual(order,[online.url]);
    assert.equal((await readerState(order.at(-1))).page,86);
    order.length=0;offline=false;preference='cloud';await refresh();order.length=0;signingDelay=1200;
    let release;const promise=new Promise(r=>release=r);pullGate={promise,resolve:release};
    assert.equal((await open('online')).ok,true);
    assert.equal(order.filter(x=>x===address).length,1);
    assert.ok(order.includes('pull')&&order.includes('open-direct'));
    assert.equal(data.books[0].progress.page,86);
    pullGate=null;signingDelay=0;
    assert.equal(data.books[0].url,online.url);
    const tab={id:17,url:address,status:'complete'};
    const previousVisit=data.books[0].lastOpenedAt;
    chrome.tabs.onUpdated.emit(tab.id,{status:'complete'},tab);
    chrome.tabs.get=async()=>tab;
    chrome.tabs.onActivated.emit({tabId:tab.id});
    const cloud=await readerState(address);
    assert.equal(data.books[0].lastOpenedAt,previousVisit,'the public lock page is not a visit');
    const paint=(createdAt,sourceUrl=address)=>new Promise(resolve=>chrome.runtime.onMessage.emit(
      {namespace:'weblibrary',type:'reader-painted',sourceUrl,recordId:cloud.recordId,createdAt},
      {url:readerBase(),frameId:2,tab},resolve));
    assert.equal((await paint(cloud.createdAt+1)).tracked,false,'reject a different enrollment');
    assert.equal((await paint(cloud.createdAt,online.url)).ok,false,'reject a different document');
    assert.equal(data.books[0].lastOpenedAt,previousVisit);
    chrome.tabs.get=async()=>({...tab,active:false});
    assert.equal((await paint(cloud.createdAt)).tracked,false,'ignore a tab hidden before delivery');
    assert.equal(data.books[0].lastOpenedAt,previousVisit);
    chrome.tabs.get=async()=>({...tab,active:true});
    assert.equal((await paint(cloud.createdAt)).tracked,true);
    assert.ok(data.books[0].lastOpenedAt>0);
    assert.equal(data.books[0].progress.page,86);
    assert.equal(cloud.recordId,online.id);
    assert.equal(cloud.downloadUrl,cloudURL);
    assert.equal(cloud.page,86);
    assert.equal(order.filter(x=>x==='open-direct').length,1,'Reader uses the handed-off ticket');
    assert.ok(!JSON.stringify(data.books).includes('X-Amz-Signature'));
    // A cloud tab must not win after switching back to the original address.
    const savedTab={id:17,windowId:1,url:address};
    chrome.tabs.query=async()=>[savedTab];chrome.tabs.get=async()=>savedTab;
    chrome.runtime.sendMessage=async()=>({recordId:online.id,accessId:'domain-fixture',createdAt:0});
    chrome.tabs.update=async()=>{throw Error('stale cloud tab activated');};
    order.length=0;preference='source';await refresh();order.length=0;
    assert.equal((await open('online')).ok,true);
    assert.equal(order.at(-1),online.url);
    assert.equal((await readerState(order.at(-1))).page,86);
    assert.ok(!order.includes('open-direct'));
    chrome.tabs.query=async()=>[];
    order.length=0;preference='cloud';await refresh();order.length=0;
    assert.equal((await open('online')).ok,true);
    assert.equal(order.filter(x=>x===address).length,1);
    assert.equal((await readerState(address)).page,86);
    // Another device can move backward immediately after our last pull.
    // Fresh configuration must never make cached progress authoritative.
    remotePage=2;remoteRevision=2;order.length=0;
    const gate=Promise.withResolvers(),created=Promise.withResolvers();
    pullGate={promise:gate.promise,resolve(){}};
    chrome.tabs.create=async({url})=>{order.push(url);created.resolve();return {id:17,url};};
    const opening=open('online');
    try{
      await Promise.race([created.promise,opening.then(()=>assert.fail('opened without a tab'))]);
      assert.equal(data.books[0].progress.page,86,'navigation starts before the pull resolves');
      assert.equal(order.filter(x=>x===address).length,1);
      const state=readerState(address);
      gate.resolve();
      assert.equal((await opening).ok,true);
      assert.equal((await state).page,2);
    }finally{gate.resolve();pullGate=null;}
    assert.equal(data.books[0].progress.page,2);
    assert.ok(order.includes('pull'));
    assert.ok(!order.includes('settings'));
    assert.ok(order.includes('open-direct'),'fresh signing for every new cloud reader');
    // A failed grant must not replace a user's subsequent navigation.
    order.length=0;offline=true;
    chrome.tabs.get=async()=>({...savedTab,pendingUrl:'https://example.test/elsewhere'});
    const updates=[];
    chrome.tabs.update=async(id,{url})=>{assert.equal(id,17);updates.push(url);order.push(url);};
    assert.equal((await open('online')).ok,true);
    assert.deepEqual(order,[address]);
    assert.deepEqual(updates,[]);
    chrome.tabs.get=async()=>savedTab;
    offline=false;order.length=0;mode='off';
    assert.equal((await open('online')).ok,true);
    assert.deepEqual(updates,[online.url]);
    assert.equal(order.at(-1),online.url,'discard signed cloud URL if pull reports inactive mode');
    for(let i=0;i<100&&data[CLOUD_KEY].mode!=='off';i++)await new Promise(r=>setTimeout(r,10));
    assert.equal(data[CLOUD_KEY].mode,'off','mode denial triggers background settings refresh');
  }finally{globalThis.fetch=originalFetch;}
});

test('background exposes automatic and manual sync outcomes without duplicate requests',async()=>{
  const online={id:'online',tracked:true,kind:'pdf',type:'online',url:'https://example.test/a.pdf'};
  const data={books:[online],shelves:[{id:'reading',name:'未分类'}],[ACCOUNT_KEY]:{token:'a'.repeat(43),expiresAt:Date.now()+100000}};
  const key=await recordKey('user',online);
  let pulls=0,fail=false,release,entered;
  const originalFetch=globalThis.fetch;
  globalThis.fetch=async(url,options)=>{
    if(url.endsWith('/settings'))return Response.json({user_id:'user',sync_mode:'orna_cloud',updated_at:1});
    if(url.endsWith('/library/list'))return Response.json({error:'library_consent_required'},{status:403});
    if(url.endsWith('/pull')){
      pulls++;
      if(entered){entered();await new Promise(r=>{release=r;});}
      if(fail)throw Error('private error');
      assert.deepEqual(JSON.parse(options.body),{keys:[key]});
      return Response.json({records:[{key,page:86,revision:1}]});
    }
    assert.fail('unexpected network request '+url);
  };
  globalThis.chrome={
    storage:{local:fixtureStorage(data)},
    permissions:{onAdded:event(),contains:async()=>false},
    extension:{isAllowedFileSchemeAccess:async()=>false},
    alarms:{create:async()=>{},onAlarm:event()},
    runtime:{id:'test',getURL:path=>'chrome-extension://test/'+path,onMessage:event(),onInstalled:event(),onStartup:event()},
    tabs:{onUpdated:event(),onActivated:event(),onRemoved:event(),query:async()=>[]}
  };
  try{
    startDomainController();
    const send=type=>new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'orna-cloud',type},{id:'test',url:'chrome-extension://test/src/library.html'},resolve));
    assert.equal((await send('status')).syncState,'never');
    const inFlight=new Promise(r=>{entered=r;});
    const first=send('sync'),second=send('sync');
    await inFlight;
    assert.equal((await send('snapshot')).syncState,'syncing');
    assert.equal((await send('status')).syncState,'syncing');
    release();entered=null;
    const result=await first;assert.equal(result.syncState,'success');
    assert.deepEqual(await second,result);assert.equal(pulls,1);
    fail=true;
    const failed=await send('sync');
    assert.equal(failed.syncState,'error');
    assert.equal(failed.lastSyncAt,result.lastSyncAt);
    assert.ok(!JSON.stringify(failed).includes('private error'));
    assert.equal((await send('status')).syncState,'error');
    fail=false;
    chrome.alarms.onAlarm.emit({name:'orna-cloud-progress'});
    for(let i=0;i<50;i++){
      if((await send('snapshot')).syncState==='success')break;
      await new Promise(r=>setTimeout(r,10));
    }
    assert.equal((await send('snapshot')).syncState,'success');
    assert.equal(pulls,3);
  }finally{globalThis.fetch=originalFetch;}
});

test('record-list refresh pulls remote progress without opening any PDF',async()=>{
  const book={id:'unopened',tracked:true,kind:'pdf',type:'online',url:'https://example.test/unopened.pdf',progress:{version:2,page:5,updatedAt:1}};
  const data={books:[book],shelves:[{id:'reading',name:'未分类'}],[ACCOUNT_KEY]:{token:'a'.repeat(43),expiresAt:Date.now()+100000}};
  const key=await recordKey('user',book);
  let pulls=0;
  const originalFetch=globalThis.fetch;
  globalThis.fetch=async(url)=>{
    if(url.endsWith('/settings'))return Response.json({user_id:'user',sync_mode:'orna_cloud',updated_at:1});
    if(url.endsWith('/library/list'))return Response.json({error:'library_consent_required'},{status:403});
    if(url.endsWith('/pull')){pulls++;return Response.json({records:[{key,page:86,revision:1}]});}
    assert.fail('unexpected request '+url);
  };
  globalThis.chrome={
    storage:{local:fixtureStorage(data)},
    permissions:{onAdded:event(),contains:async()=>false},
    extension:{isAllowedFileSchemeAccess:async()=>false},
    alarms:{create:async()=>{},onAlarm:event()},
    runtime:{onMessage:event(),onInstalled:event(),onStartup:event()},
    tabs:{onUpdated:event(),onActivated:event(),onRemoved:event(),query:async()=>[],create:async()=>assert.fail('opened a tab')}
  };
  try{
    startDomainController();
    const result=await new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'weblibrary',type:'refresh-cloud-progress'},{},resolve));
    assert.equal(result.ok,true);
    assert.equal(pulls,1);
    assert.equal(data.books[0].progress.page,86);
  }finally{globalThis.fetch=originalFetch;}
});

test('fresh signed-in storage restores cloud catalog before pulling the PDF page',async()=>{
  const {libraryKey}=await import('../src/cloud-library.mjs');
  const payload={kind:'record',source:'online_pdf',url:'https://example.test/restored.pdf',local_id:null,content_hash:null,title:'Restored',category_id:null,reading_status:'reading',created_at:100};
  const row={key:await libraryKey('user',payload),payload,revision:1,sequence:1,mutation_id:crypto.randomUUID(),updated_at:100};
  const key=await recordKey('user',{url:payload.url,kind:'pdf',tracked:true});
  const data={books:[],shelves:[{id:'reading',name:'未分类'}],[ACCOUNT_KEY]:{token:'a'.repeat(43),expiresAt:Date.now()+100000}};
  const calls=[],originalFetch=globalThis.fetch;
  globalThis.fetch=async(url,options)=>{
    calls.push(url.split('/').slice(-2).join('/'));
    if(url.endsWith('/settings'))return Response.json({user_id:'user',sync_mode:'orna_cloud',updated_at:1});
    if(url.endsWith('/library/list'))return Response.json({records:[row],next_cursor:1,has_more:false});
    if(url.endsWith('/progress/pull')){assert.deepEqual(JSON.parse(options.body),{keys:[key]});return Response.json({records:[{key,page:86,revision:1}]});}
    assert.fail('Unexpected request '+url);
  };
  globalThis.chrome={
    storage:{local:fixtureStorage(data)},
    permissions:{onAdded:event(),contains:async()=>false},extension:{isAllowedFileSchemeAccess:async()=>false},
    alarms:{create:async()=>{},onAlarm:event()},
    runtime:{id:'test',getURL:path=>'chrome-extension://test/'+path,onMessage:event(),onInstalled:event(),onStartup:event()},
    tabs:{onUpdated:event(),onActivated:event(),onRemoved:event(),query:async()=>[]}
  };
  try{
    startDomainController();
    const send=type=>new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'orna-cloud',type},{id:'test',url:'chrome-extension://test/src/library.html'},resolve));
    assert.equal((await send('sync')).syncState,'success');
    assert.equal(data.books.length,1);assert.equal(data.books[0].title,'Restored');
    assert.equal(data.books[0].progress.page,86);
    assert.deepEqual(calls,['v1/settings','library/list','progress/pull']);
  }finally{globalThis.fetch=originalFetch;}
});

test('continue reading preempts an in-flight background full sync without waiting for its network request',async()=>{
  const book={id:'book',tracked:true,kind:'pdf',type:'online',url:'https://example.test/book.pdf',progress:{version:2,page:45,updatedAt:1}};
  const data={books:[book],shelves:[{id:'reading',name:'未分类'}],[ACCOUNT_KEY]:{user:{id:'user'},token:'a'.repeat(43),expiresAt:Date.now()+100000}};
  const key=await recordKey('user',book);
  const urls=[],calls=[];let entered,blocked=false,aborted=false;
  const waiting=new Promise(r=>entered=r),originalFetch=globalThis.fetch;
  globalThis.fetch=async(url,opts)=>{
    calls.push(url);
    if(url.endsWith('/settings'))return Response.json({user_id:'user',sync_mode:'orna_cloud',updated_at:1,online_pdf_preference:'source',store_online_pdfs:true});
    if(url.endsWith('/library/list'))return Response.json({error:'library_consent_required'},{status:403});
    if(url.endsWith('/pull')){
      if(blocked){blocked=false;entered();await new Promise((resolve,reject)=>opts.signal.addEventListener('abort',()=>{aborted=true;reject(opts.signal.reason);},{once:true}));}
      return Response.json({records:[{key,page:45,revision:1}]});
    }
    assert.fail('unexpected request '+url);
  };
  globalThis.chrome={
    storage:{local:fixtureStorage(data)},
    permissions:{onAdded:event(),contains:async()=>false},extension:{isAllowedFileSchemeAccess:async()=>false},
    alarms:{create:async()=>{},onAlarm:event()},
    runtime:{onMessage:event(),onInstalled:event(),onStartup:event()},
    tabs:{onUpdated:event(),onActivated:event(),onRemoved:event(),query:async()=>[],create:async({url})=>urls.push(url)}
  };
  try{
    startDomainController();
    const send=(type,extra={})=>new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'weblibrary',type,...extra},{},resolve));
    assert.equal((await send('refresh-cloud-progress')).ok,true);
    blocked=true;
    const refresh=send('refresh-cloud-progress');await waiting;
    const start=performance.now();
    const result=await Promise.race([send('open-record',{bookId:book.id}),new Promise(resolve=>setTimeout(()=>resolve({timeout:true}),500))]);
    assert.equal(result.ok,true);assert.equal(aborted,true);
    assert.deepEqual(urls,[book.url]);
    assert.equal(data.books[0].progress.page,45);
    assert.ok(performance.now()-start<500);
    assert.ok(result.timings.totalMs<500);
    await refresh;
  }finally{globalThis.fetch=originalFetch;}
});

test('a stale cached page uses a bounded pull and opens locally if the API is slow',async()=>{
  const book={id:'slow',tracked:true,kind:'pdf',type:'online',url:'https://example.test/slow.pdf',progress:{version:2,page:45,updatedAt:1}};
  const data={books:[book],shelves:[{id:'reading',name:'未分类'}],[ACCOUNT_KEY]:{user:{id:'user'},token:'a'.repeat(43),expiresAt:Date.now()+100000}};
  const key=await recordKey('user',book);
  const urls=[];let slow=false,aborted=false;
  const originalFetch=globalThis.fetch;
  globalThis.fetch=async(url,opts)=>{
    if(url.endsWith('/settings'))return Response.json({user_id:'user',sync_mode:'orna_cloud',updated_at:1,online_pdf_preference:'source',store_online_pdfs:true});
    if(url.endsWith('/library/list'))return Response.json({error:'library_consent_required'},{status:403});
    if(url.endsWith('/pull')){
      if(slow)await new Promise((resolve,reject)=>opts.signal.addEventListener('abort',()=>{aborted=true;reject(opts.signal.reason);},{once:true}));
      return Response.json({records:[{key,page:45,revision:1}]});
    }
    assert.fail('unexpected request '+url);
  };
  globalThis.chrome={
    storage:{local:fixtureStorage(data)},
    permissions:{onAdded:event(),contains:async()=>false},extension:{isAllowedFileSchemeAccess:async()=>false},
    alarms:{create:async()=>{},onAlarm:event()},
    runtime:{onMessage:event(),onInstalled:event(),onStartup:event()},
    tabs:{onUpdated:event(),onActivated:event(),onRemoved:event(),query:async()=>[],create:async({url})=>urls.push(url)}
  };
  try{
    startDomainController();
    const send=(type,extra={})=>new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'weblibrary',type,...extra},{},resolve));
    assert.equal((await send('refresh-cloud-progress')).ok,true);
    data[CLOUD_KEY].known[key].checkedAt=Date.now()-31000;slow=true;
    const guard=setTimeout(()=>{},1800);
    let result;try{result=await send('open-record',{bookId:book.id});}finally{clearTimeout(guard);}
    assert.equal(result.ok,true);assert.equal(aborted,true);
    assert.deepEqual(urls,[book.url]);
    assert.equal(data.books[0].progress.page,45);
    assert.ok(result.timings.totalMs<1500);
    // Let the deferred dirty-page retry complete under this fixture.
    slow=false;await new Promise(resolve=>setTimeout(resolve,2100));
  }finally{globalThis.fetch=originalFetch;}
});

test('guest PDFs retain their original URLs without cloud configuration or progress requests',async()=>{
  const online={id:'online',tracked:true,kind:'pdf',type:'online',url:'https://example.test/saved.pdf',progress:{version:2,page:45,updatedAt:1}};
  const local={...online,id:'local',type:'local',url:'file:///tmp/local.pdf'};
  const data={books:[online,local],shelves:[{id:'reading',name:'未分类'}],[CLOUD_KEY]:{mode:'orna_cloud',settingsScope:'old'}};
  const reads=[],requests=[],urls=[],originalFetch=globalThis.fetch;
  globalThis.fetch=async url=>{requests.push(url);throw Error('No network');};
  globalThis.chrome={
    storage:{local:fixtureStorage(data,{onRead:keys=>reads.push(...keys)})},
    permissions:{onAdded:event(),contains:async()=>false},extension:{isAllowedFileSchemeAccess:async()=>false},
    alarms:{create:async()=>{},onAlarm:event()},
    runtime:{onMessage:event(),onInstalled:event(),onStartup:event()},
    tabs:{onUpdated:event(),onActivated:event(),onRemoved:event(),query:async()=>[],create:async({url})=>urls.push(url)}
  };
  try{
    await startDomainController().ready;
    const send=(bookId)=>new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'weblibrary',type:'open-record',bookId},{},resolve));
    reads.length=0;requests.length=0;
    assert.equal((await send(online.id)).ok,true);
    const denied=await send(local.id);
    assert.equal(denied.ok,false);
    assert.match(denied.error,/允许访问文件网址/);
    assert.deepEqual(urls,[online.url]);
    assert.deepEqual(requests,[]);
    assert.ok(!reads.includes(CLOUD_KEY),'signed-out open must skip settings and progress state');
    assert.ok(!reads.includes('ornaPdfStorageV1'),'signed-out open must skip cloud storage state');
    chrome.extension.isAllowedFileSchemeAccess=async()=>true;
    for(const book of [online,local]){
      assert.equal((await send(book.id)).ok,true);
      assert.equal(urls.at(-1),book.url);
      assert.equal((await readerState(book.url)).page,45);
    }
    // Invalid account credentials cannot be treated as a guest session.
    data[ACCOUNT_KEY]={token:'a'.repeat(43),expiresAt:Date.now()-1,user:{id:'old'}};
    for(const book of [online,local])assert.equal((await send(book.id)).ok,false);
    assert.equal(urls.length,3);
    assert.deepEqual(requests,[]);
  }finally{globalThis.fetch=originalFetch;}
});

test('settings alarm refreshes independently; stale cached off never runs progress or signing',async()=>{
  const book={id:'b',tracked:true,kind:'pdf',type:'online',url:'https://example.test/off.pdf',progress:{page:7}};
  const data={books:[book],shelves:[{id:'reading',name:'未分类'}],[ACCOUNT_KEY]:{user:{id:'u'},token:'a'.repeat(43),refreshToken:'r'.repeat(43),deviceId:'device',scope:'device:stable',expiresAt:Date.now()+1e6}};
  const calls=[],opened=[],alarms=new Map();
  let mode='off';const original=globalThis.fetch;
  globalThis.fetch=async url=>{calls.push(url.split('/').at(-1));if(url.endsWith('/settings'))return Response.json({user_id:'u',sync_mode:mode,updated_at:mode==='off'?1:2});if(url.endsWith('/pull'))return Response.json({records:[]});assert.fail('unexpected '+url);};
  globalThis.chrome={storage:{local:fixtureStorage(data)},permissions:{onAdded:event(),contains:async()=>false},extension:{isAllowedFileSchemeAccess:async()=>false},alarms:{create:async(n,o)=>alarms.set(n,o),onAlarm:event()},runtime:{id:'test',getURL:p=>'chrome-extension://test/'+p,onMessage:event(),onInstalled:event(),onStartup:event()},tabs:{onUpdated:event(),onActivated:event(),onRemoved:event(),query:async()=>[],create:async({url})=>opened.push(url)}};
  try{
    startDomainController();
    const send=type=>new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'orna-cloud',type},{id:'test',url:'chrome-extension://test/src/library.html'},resolve));
    const open=()=>new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'weblibrary',type:'open-record',bookId:'b'},{},resolve));
    assert.equal((await send('status')).state,'disabled');
    assert.equal(alarms.get('orna-cloud-settings').periodInMinutes,0.5);
    data[CLOUD_KEY].settingsCheckedAt=0;calls.length=0;
    assert.equal((await open()).ok,true);assert.deepEqual(calls,[]);
    assert.equal(opened.at(-1),book.url);
    assert.equal((await readerState(opened.at(-1))).page,7);
    mode='orna_cloud';chrome.alarms.onAlarm.emit({name:'orna-cloud-settings'});
    for(let i=0;i<100&&data[CLOUD_KEY].mode!=='orna_cloud';i++)await new Promise(r=>setTimeout(r,10));
    assert.deepEqual(calls,['settings']);assert.equal(data[CLOUD_KEY].mode,'orna_cloud');
    await send('status');assert.deepEqual(calls,['settings']);
    calls.length=0;assert.equal((await open()).ok,true);assert.deepEqual(calls,['pull']);
  }finally{globalThis.fetch=original;}
});

test('missing account settings opens locally without waiting for a blocked settings service',async()=>{
  const book={id:'b',tracked:true,kind:'pdf',type:'online',url:'https://example.test/initial.pdf',progress:{version:2,page:9,updatedAt:1}};
  const data={books:[book],shelves:[{id:'reading',name:'未分类'}],[ACCOUNT_KEY]:{user:{id:'u'},token:'a'.repeat(43),expiresAt:Date.now()+1e6}};
  const opened=[],calls=[];let release;
  const gate=new Promise(r=>release=r),original=globalThis.fetch;
  globalThis.fetch=async(url)=>{calls.push(url);assert.ok(url.endsWith('/settings'));await gate;return Response.json({user_id:'u',sync_mode:'off',updated_at:1});};
  globalThis.chrome={storage:{local:fixtureStorage(data)},permissions:{onAdded:event(),contains:async()=>false},extension:{isAllowedFileSchemeAccess:async()=>false},alarms:{create:async()=>{},onAlarm:event()},runtime:{onMessage:event(),onInstalled:event(),onStartup:event()},tabs:{onUpdated:event(),onActivated:event(),onRemoved:event(),query:async()=>[],create:async({url})=>opened.push(url)}};
  try{
    startDomainController();
    const open=new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'weblibrary',type:'open-record',bookId:'b'},{},resolve));
    const result=await Promise.race([open,new Promise(resolve=>setTimeout(()=>resolve({timeout:true}),500))]);
    assert.equal(result.ok,true);assert.deepEqual(opened,[book.url]);assert.equal(data.books[0].progress.page,9);
    release();
    for(let i=0;i<100&&data[CLOUD_KEY]?.mode!=='off';i++)await new Promise(r=>setTimeout(r,10));
    assert.equal(data[CLOUD_KEY].mode,'off');assert.equal(calls.length,1);
  }finally{release();globalThis.fetch=original;}
});

test('first open on a new device restores remote progress before Reader when settings are not cached',async()=>{
  const book={id:'b',tracked:true,kind:'pdf',type:'online',url:'https://example.test/new-device.pdf'};
  const key=await recordKey('u',book);
  const data={books:[book],shelves:[{id:'reading',name:'未分类'}],coverStatuses:{b:{state:'ready'}},[ACCOUNT_KEY]:{user:{id:'u'},token:'a'.repeat(43),expiresAt:Date.now()+1e6}};
  const calls=[],opened=[],original=globalThis.fetch;
  globalThis.fetch=async(url,options)=>{
    calls.push(url.split('/').at(-1));
    if(url.endsWith('/settings'))return Response.json({user_id:'u',sync_mode:'orna_cloud',updated_at:1});
    if(url.endsWith('/pull')){assert.deepEqual(JSON.parse(options.body),{keys:[key]});return Response.json({records:[{key,page:7,revision:1}]});}
    assert.fail('unexpected request '+url);
  };
  globalThis.chrome={storage:{local:fixtureStorage(data)},permissions:{onAdded:event(),contains:async()=>false},extension:{isAllowedFileSchemeAccess:async()=>false},alarms:{create:async()=>{},onAlarm:event()},runtime:{onMessage:event(),onInstalled:event(),onStartup:event()},tabs:{onUpdated:event(),onActivated:event(),onRemoved:event(),query:async()=>[],create:async({url})=>opened.push(url)}};
  try{
    startDomainController();
    const open=()=>new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'weblibrary',type:'open-record',bookId:'b'},{},resolve));
    assert.equal((await open()).ok,true);
    assert.equal(opened.at(-1),book.url);
    assert.equal((await readerState(opened.at(-1))).page,7);
    assert.equal(data.books[0].progress.page,7);
    assert.deepEqual(calls,['settings','pull']);
    calls.length=0;
    assert.equal((await open()).ok,true);
    assert.deepEqual(calls,['pull'],'cached settings must never be refreshed per resume');
  }finally{globalThis.fetch=original;}
});

test('restored local PDF opens the cloud copy at synced page without a device path',async()=>{
  const localId=crypto.randomUUID();
  const payload={kind:'record',source:'local_pdf',url:null,local_id:localId,content_hash:null,title:'Local PDF',category_id:null,reading_status:'reading',created_at:100};
  const row={key:await libraryKey('user',payload),payload,revision:1,sequence:1,mutation_id:crypto.randomUUID(),updated_at:100};
  const key=await recordKey('user',{kind:'pdf',type:'local',tracked:true,cloudLocalId:localId,url:''});
  const signed='https://'+'a'.repeat(32)+'.r2.cloudflarestorage.com/orna-storage/user/'+row.key+'/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/local.pdf?X-Amz-Signature='+'b'.repeat(64);
  const data={books:[],shelves:[{id:'reading',name:'未分类'}],[ACCOUNT_KEY]:{user:{id:'user'},token:'a'.repeat(43),expiresAt:Date.now()+100000}};
  const urls=[],originalFetch=globalThis.fetch;
  let denyDownload=false;
  globalThis.fetch=async(url,options)=>{
    if(url.endsWith('/settings'))return Response.json({user_id:'user',sync_mode:'orna_cloud',updated_at:1,sync_local_pdfs:true,store_online_pdfs:false});
    if(url.endsWith('/library/list'))return Response.json({records:[row],next_cursor:1,has_more:false});
    if(url.endsWith('/progress/pull')){assert.deepEqual(JSON.parse(options.body),{keys:[key]});return Response.json({records:[{key,page:86,revision:1}]});}
    if(url.endsWith('/pdf/'+row.key))return Response.json({status:'stored'});
    if(url.endsWith('/open-direct'))return denyDownload?new Response(null,{status:403}):Response.json({url:signed,cache_version:'v'.repeat(42)+'A'});
    assert.fail('Unexpected request '+url);
  };
  globalThis.chrome={
    storage:{local:fixtureStorage(data)},
    permissions:{onAdded:event(),contains:async()=>false},extension:{isAllowedFileSchemeAccess:async()=>false},
    alarms:{create:async()=>{},onAlarm:event()},
    runtime:{id:'test',getURL:path=>'chrome-extension://test/'+path,onMessage:event(),onInstalled:event(),onStartup:event()},
    tabs:{onUpdated:event(),onActivated:event(),onRemoved:event(),query:async()=>[],create:async({url})=>urls.push(url)}
  };
  try{
    startDomainController();
    const send=type=>new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'orna-cloud',type},{id:'test',url:'chrome-extension://test/src/library.html'},resolve));
    assert.equal((await send('sync')).syncState,'success');
    assert.equal(data.books[0].url,'');assert.equal(data.books[0].progress.page,86);
    const result=await new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'weblibrary',type:'open-record',bookId:data.books[0].id},{},resolve));
    assert.equal(result.ok,true,result.error);
    assert.equal(urls.at(-1),'https://swordlab.dev/orna/pdf/'+row.key+'.pdf');
    const state=await readerState(urls.at(-1));
    assert.equal(state.recordId,data.books[0].id);
    assert.equal(state.downloadUrl,signed);
    assert.equal(state.sourceKind,'cloud');
    assert.equal(state.cacheVersion,'v'.repeat(42)+'A');
    assert.equal(state.page,86);
    assert.equal(data.books[0].url,'');assert.equal(data.books[0].cloudLocalId,localId);
    assert.ok(!JSON.stringify(data.books).includes('X-Amz-Signature'));
    denyDownload=true;
    const denied=await new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'weblibrary',type:'open-record',bookId:data.books[0].id},{},resolve));
    assert.equal(denied.ok,false);
    assert.equal(urls.length,1,'no orphaned public tab when the only copy is denied');
    delete data[ACCOUNT_KEY];
    const missing=await new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'weblibrary',type:'open-record',bookId:data.books[0].id},{},resolve));
    assert.equal(missing.ok,false);
    assert.equal(missing.error,'本地源路径和云端 PDF 均不可用。');
    assert.equal(urls.length,1);
    // This flat domain fixture tests source fallback only. The actual
    // worker must lock account-owned records on logout (scoped acceptance).
    const originalPath='file:///tmp/original.pdf';
    data.books[0].url=originalPath;
    globalThis.fetch=async()=>assert.fail('signed-out local read must not request cloud services');
    chrome.extension.isAllowedFileSchemeAccess=async()=>true;
    const open=()=>new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'weblibrary',type:'open-record',bookId:data.books[0].id},{},resolve));
    assert.equal((await open()).ok,true);
    assert.equal(urls.at(-1),originalPath);
    const guest=await readerState(urls.at(-1));
    assert.equal(guest.page,86);
    assert.equal(guest.recordId,data.books[0].id);
    assert.equal(guest.downloadUrl,undefined);
    assert.equal(data.books[0].type,'local');
    assert.equal(data.books[0].cloudLocalId,localId);
    data[ACCOUNT_KEY]={token:'a'.repeat(43),expiresAt:Date.now()-1,user:{id:'user'}};
    assert.equal((await open()).ok,false);
    assert.equal(urls.length,2);
  }finally{globalThis.fetch=originalFetch;}
});

test('enabling local PDF storage starts upload from settings alarm without a full-sync alarm',async()=>{
  const id=crypto.randomUUID(),userId='local-toggle';
  const book={id,cloudLocalId:id,tracked:true,kind:'pdf',type:'local',url:'file:///tmp/%E5%AE%89%E9%98%B3%20120.pdf',title:'Local PDF',firstOpenedAt:100,lastOpenedAt:100,shelfId:'reading',readingStatus:'unread'};
  const payload={kind:'record',source:'local_pdf',url:book.url,local_id:id,content_hash:null,title:book.title,category_id:null,reading_status:'unread',created_at:100};
  const key=await libraryKey(userId,payload),row={key,payload,revision:1,sequence:1,mutation_id:crypto.randomUUID(),updated_at:100};
  const data={books:[book],shelves:[{id:'reading',name:'未分类'}],coverStatuses:{[id]:{state:'ready'}},[ACCOUNT_KEY]:{token:'a'.repeat(43),refreshToken:'r'.repeat(43),deviceId:'device',scope:'device:stable',expiresAt:Date.now()+100000},ornaCloudLibraryV1:{userId,mode:'orna_cloud',cursor:1,known:{[key]:row},deletes:{},pending:{},consentRequired:false,settingsUpdatedAt:1}};
  const calls=[],originalFetch=globalThis.fetch;
  let localEnabled=false,stored=false;
  const signed='https://'+'a'.repeat(32)+'.r2.cloudflarestorage.com/orna-storage/'+userId+'/'+key+'/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/local.pdf?X-Amz-Signature='+'b'.repeat(64);
  globalThis.fetch=async(url,options)=>{
    calls.push(url);
    if(url.endsWith('/settings'))return Response.json({user_id:userId,sync_mode:'orna_cloud',updated_at:localEnabled?2:1,sync_local_pdfs:localEnabled,store_online_pdfs:true});
    if(url.endsWith('/library/list'))return Response.json({records:[],next_cursor:1,has_more:false});
    if(url.endsWith('/progress/pull'))return Response.json({records:[]});
    if(url.endsWith('/pdf/'+key))return Response.json({status:stored?'stored':'missing'});
    if(url.endsWith('/upload-start'))return Response.json({session:'session',partSize:8*1024*1024,maxBytes:1024**3});
    if(url===book.url)return new Response('%PDF-1.7 test');
    if(url.endsWith('/upload-part'))return Response.json({url:signed+'&uploadId=upload&partNumber=1'});
    if(url.startsWith(signed)&&options.method==='PUT')return new Response(null,{headers:{ETag:'a'.repeat(32)}});
    if(url.endsWith('/upload-complete')){stored=true;return Response.json({status:'stored'});}
    assert.fail('unexpected request '+url);
  };
  globalThis.chrome={storage:{local:fixtureStorage(data)},permissions:{onAdded:event(),contains:async()=>true},extension:{isAllowedFileSchemeAccess:async()=>true},alarms:{create:async()=>{},onAlarm:event()},runtime:{id:'test',getURL:p=>'chrome-extension://test/'+p,onMessage:event(),onInstalled:event(),onStartup:event()},tabs:{onUpdated:event(),onActivated:event(),onRemoved:event(),query:async()=>[]}};
  try{
    startDomainController();
    const status=()=>new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'orna-cloud',type:'status'},{id:'test',url:'chrome-extension://test/src/library.html'},resolve));
    assert.equal((await status()).state,'enabled');
    assert.equal(data.ornaPdfStorageV1.localEnabled,false);
    localEnabled=true;
    chrome.alarms.onAlarm.emit({name:'orna-cloud-settings'});
    for(let i=0;i<150&&data.ornaPdfStorageV1.records[id]?.status!=='stored';i++)await new Promise(r=>setTimeout(r,10));
    assert.equal(data.ornaPdfStorageV1.localEnabled,true);
    assert.equal(data.ornaPdfStorageV1.records[id]?.status,'stored');
    assert.equal(calls.filter(url=>url.endsWith('/upload-start')).length,1);
    assert.equal(calls.filter(url=>url===book.url).length,1);
    // Repeating unchanged settings must not launch another library scan.
    const before=calls.filter(url=>url.endsWith('/library/list')).length;
    chrome.alarms.onAlarm.emit({name:'orna-cloud-settings'});
    await new Promise(r=>setTimeout(r,650));
    assert.equal(calls.filter(url=>url.endsWith('/library/list')).length,before);
  }finally{globalThis.fetch=originalFetch;}
});

// The server can change effective limits without writing the preference row.
test('settings alarm alone reconciles effective entitlement expansion and resume',async()=>{
  const data={books:[],shelves:[{id:'reading',name:'未分类'}],[ACCOUNT_KEY]:{token:'a'.repeat(43),scope:'device:stable',expiresAt:Date.now()+1e6}};
  let mode='off',limits={synced_records:0,storage_bytes:0};const calls=[],original=globalThis.fetch;
  globalThis.fetch=async url=>{calls.push(url);
    if(url.endsWith('/settings'))return Response.json({user_id:'u',sync_mode:mode,updated_at:1,entitlement_limits:limits,local_pdf_progress_sync:mode==='orna_cloud',sync_local_pdfs:false,store_online_pdfs:false});
    if(url.endsWith('/library/list'))return Response.json({records:[],next_cursor:0,has_more:false});
    if(url.endsWith('/progress/pull'))return Response.json({records:[]});
    assert.fail('unexpected '+url);
  };
  globalThis.chrome={storage:{local:fixtureStorage(data)},permissions:{onAdded:event(),contains:async()=>false},extension:{isAllowedFileSchemeAccess:async()=>false},alarms:{create:async()=>{},onAlarm:event()},runtime:{id:'test',getURL:p=>'chrome-extension://test/'+p,onMessage:event(),onInstalled:event(),onStartup:event()},tabs:{onUpdated:event(),onActivated:event(),onRemoved:event(),query:async()=>[]}};
  try{
    const controller=startDomainController();
    const scanCount=()=>calls.filter(url=>url.endsWith('/library/list')).length;
    await controller.scheduleSettingsRefresh();assert.equal(scanCount(),0);
    const poll=async()=>{await controller.scheduleSettingsRefresh();await new Promise(r=>setTimeout(r,750));};
    mode='orna_cloud';limits={synced_records:1000,storage_bytes:20_000_000_000};await poll();assert.equal(scanCount(),1,'Free to Plus');
    await poll();assert.equal(scanCount(),1,'unchanged Plus');
    limits={synced_records:null,storage_bytes:100_000_000_000};await poll();assert.equal(scanCount(),2,'Plus to Pro even with unchanged flags and timestamp');
    await poll();assert.equal(scanCount(),2,'unchanged Pro');
    mode='off';await poll();assert.equal(scanCount(),2,'opt-out');
    limits={synced_records:0,storage_bytes:0};await poll();
    mode='orna_cloud';limits={synced_records:null,storage_bytes:100_000_000_000};await poll();
    assert.equal(scanCount(),3,'direct Free to Pro with retained opt-in');
    mode='off';await poll();assert.equal(scanCount(),3);
    limits={synced_records:0,storage_bytes:0};await poll();
    limits={synced_records:null,storage_bytes:100_000_000_000};await poll();
    assert.equal(scanCount(),3,'Free to Pro with explicit Sync Off stays local');
    mode='orna_cloud';await poll();assert.equal(scanCount(),4,'enabled Pro reconciles');
  }finally{globalThis.fetch=original;}
});
