import {fixtureStorage} from './record-storage-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {recordKey,CLOUD_KEY} from '../src/cloud-progress.mjs';
import {libraryKey} from '../src/cloud-library.mjs';
import {ACCOUNT_KEY} from '../src/account-client.mjs';
import {edgePdfRecordId,applyNativeProgress} from '../src/native-progress.mjs';
function event(){
  const listeners=[];
  return {addListener:fn=>listeners.push(fn),emit:(...args)=>listeners.forEach(fn=>fn(...args))};
}
test('continue reading pulls selected online PDF before opening, but remains local-first offline',async()=>{
  const online={id:'online',tracked:true,kind:'pdf',type:'online',url:'https://example.test/a.pdf',progress:{version:2,page:5,updatedAt:1}};
  const local={...online,id:'local',type:'local',url:'file:///tmp/a.pdf'};
  const data={books:[online,local],shelves:[{id:'reading',name:'未分类'}],[ACCOUNT_KEY]:{token:'a'.repeat(43),expiresAt:Date.now()+100000}};
  const order=[];
  let offline=false,preference='source',signingDelay=0,remotePage=86,remoteRevision=1,mode='orna_cloud',pullGate=null;
  const alarms=new Map();
  const originalFetch=globalThis.fetch;
  const navigatorDescriptor=Object.getOwnPropertyDescriptor(globalThis,'navigator');
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{userAgent:'Edg/158.0'}});
  const key=await recordKey('user',online);
  const cloudKey=await libraryKey('user',{kind:'record',source:'online_pdf',url:online.url});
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
    tabs:{onUpdated:event(),onActivated:event(),onRemoved:event(),query:async()=>[],create:async({url})=>order.push(url)}
  };
  try{
    await import('../src/background.js?cloud-lifecycle');
    const open=bookId=>new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'weblibrary',type:'open-record',bookId},{},resolve));
    const send=type=>new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'orna-cloud',type},{id:'test',url:'chrome-extension://test/src/library.html'},resolve));
    const refresh=()=>send('sync');
    assert.equal((await send('status')).state,'enabled');
    assert.equal(alarms.get('orna-cloud-settings')?.periodInMinutes,0.5);
    assert.equal(alarms.get('orna-cloud-progress')?.periodInMinutes,2);
    order.length=0;
    data[CLOUD_KEY].settingsCheckedAt=Date.now()-600000;
    assert.equal((await open('online')).ok,true);
    assert.deepEqual(order,['pull','https://example.test/a.pdf#page=86']);
    assert.equal(data.books[0].progress.page,86);
    order.length=0;
    assert.equal((await open('online')).ok,true);
    assert.deepEqual(order,['pull','https://example.test/a.pdf#page=86']);
    order.length=0;
    assert.equal((await open('local')).ok,true);
    assert.deepEqual(order,['file:///tmp/a.pdf#page=5']);
    order.length=0;offline=true;
    assert.equal((await open('online')).ok,true);
    assert.deepEqual(order,['https://example.test/a.pdf#page=86']);
    order.length=0;offline=false;preference='cloud';await refresh();order.length=0;signingDelay=1200;
    let release;const promise=new Promise(r=>release=r);pullGate={promise,resolve:release};
    assert.equal((await open('online')).ok,true);
    assert.equal(order.at(-1),cloudURL+'#page=86');
    assert.ok(order.includes('pull')&&order.includes('open-direct'));
    assert.equal(data.books[0].progress.page,86);
    pullGate=null;signingDelay=0;
    assert.equal(data.books[0].url,online.url);
    assert.equal(data.books[0].cloudReader.path,new URL(cloudURL).origin+new URL(cloudURL).pathname);
    assert.equal(data.books[0].nativeProgressRestoreSource,'url-handoff');
    assert.equal(data.books[0].nativeReaderKey,edgePdfRecordId(cloudURL));
    data.books=applyNativeProgress(data.books,new Map([[edgePdfRecordId(cloudURL),{page:1,stamp:1}]]));
    assert.equal(data.books[0].progress.page,86);
    // A new signed URL must receive the retained page even if initialization
    // has not yet confirmed the previous restore.
    order.length=0;preference='source';await refresh();order.length=0;
    assert.equal((await open('online')).ok,true);
    assert.equal(order.at(-1),'https://example.test/a.pdf#page=86');
    assert.equal(data.books[0].nativeReaderKey,edgePdfRecordId(online.url));
    assert.equal(data.books[0].cloudReader,undefined);
    // Chrome can still restore the canonical page without inventing an Edge
    // native database identity on an unsupported browser.
    Object.defineProperty(globalThis,'navigator',{configurable:true,value:{userAgent:'Chrome/158.0'}});
    order.length=0;preference='cloud';await refresh();order.length=0;
    assert.equal((await open('online')).ok,true);
    assert.equal(order.at(-1),cloudURL+'#page=86');
    assert.equal(data.books[0].cloudReader.nativeKey,undefined);
    // Another device can move backward immediately after our last pull.
    // Fresh configuration must never make cached progress authoritative.
    remotePage=2;remoteRevision=2;order.length=0;
    assert.equal((await open('online')).ok,true);
    assert.equal(order.at(-1),cloudURL+'#page=2');
    assert.equal(data.books[0].progress.page,2);
    assert.ok(order.includes('pull'));
    assert.ok(!order.includes('settings'));
    assert.ok(order.includes('open-direct'),'fresh signing for every new cloud reader');
    order.length=0;mode='off';
    assert.equal((await open('online')).ok,true);
    assert.equal(order.at(-1),online.url+'#page=2','discard signed cloud URL if pull reports inactive mode');
    for(let i=0;i<100&&data[CLOUD_KEY].mode!=='off';i++)await new Promise(r=>setTimeout(r,10));
    assert.equal(data[CLOUD_KEY].mode,'off','mode denial triggers background settings refresh');
  }finally{globalThis.fetch=originalFetch;Object.defineProperty(globalThis,'navigator',navigatorDescriptor);}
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
    await import('../src/background.js?cloud-status');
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
    await import('../src/background.js?cloud-unopened');
    const result=await new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'weblibrary',type:'refresh-native-progress'},{},resolve));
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
    await import('../src/background.js?restore-catalog');
    const send=type=>new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'orna-cloud',type},{id:'test',url:'chrome-extension://test/src/library.html'},resolve));
    assert.equal((await send('sync')).syncState,'success');
    assert.equal(data.books.length,1);assert.equal(data.books[0].title,'Restored');
    assert.equal(data.books[0].progress.page,86);
    assert.deepEqual(calls,['v1/settings','library/list','progress/pull']);
  }finally{globalThis.fetch=originalFetch;}
});

test('continue reading preempts an in-flight background full sync without waiting for its network request',async()=>{
  const book={id:'book',tracked:true,kind:'pdf',type:'online',url:'https://example.test/book.pdf',progress:{version:2,page:45,updatedAt:1}};
  const data={books:[book],shelves:[{id:'reading',name:'未分类'}],[ACCOUNT_KEY]:{token:'a'.repeat(43),expiresAt:Date.now()+100000}};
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
    await import('../src/background.js?open-priority');
    const send=(type,extra={})=>new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'weblibrary',type,...extra},{},resolve));
    assert.equal((await send('refresh-native-progress')).ok,true);
    blocked=true;
    const refresh=send('refresh-native-progress');await waiting;
    const start=performance.now();
    const result=await Promise.race([send('open-record',{bookId:book.id}),new Promise(resolve=>setTimeout(()=>resolve({timeout:true}),500))]);
    assert.equal(result.ok,true);assert.equal(aborted,true);
    assert.deepEqual(urls,[book.url+'#page=45']);
    assert.ok(performance.now()-start<500);
    assert.ok(result.timings.totalMs<500);
    await refresh;
  }finally{globalThis.fetch=originalFetch;}
});

test('a stale cached page uses a bounded pull and opens locally if the API is slow',async()=>{
  const book={id:'slow',tracked:true,kind:'pdf',type:'online',url:'https://example.test/slow.pdf',progress:{version:2,page:45,updatedAt:1}};
  const data={books:[book],shelves:[{id:'reading',name:'未分类'}],[ACCOUNT_KEY]:{token:'a'.repeat(43),expiresAt:Date.now()+100000}};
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
    await import('../src/background.js?open-deadline');
    const send=(type,extra={})=>new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'weblibrary',type,...extra},{},resolve));
    assert.equal((await send('refresh-native-progress')).ok,true);
    data[CLOUD_KEY].known[key].checkedAt=Date.now()-31000;slow=true;
    const guard=setTimeout(()=>{},1800);
    let result;try{result=await send('open-record',{bookId:book.id});}finally{clearTimeout(guard);}
    assert.equal(result.ok,true);assert.equal(aborted,true);
    assert.deepEqual(urls,[book.url+'#page=45']);
    assert.ok(result.timings.totalMs<1500);
    // Let the deferred dirty-page retry complete under this fixture.
    slow=false;await new Promise(resolve=>setTimeout(resolve,2100));
  }finally{globalThis.fetch=originalFetch;}
});

test('unsigned and expired sessions open online and local PDFs without entering cloud configuration or progress paths',async()=>{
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
    await import('../src/background.js?anonymous-resume');
    const send=(bookId)=>new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'weblibrary',type:'open-record',bookId},{},resolve));
    for(const credential of [undefined,{token:'a'.repeat(43),expiresAt:Date.now()-1}]){
      data[ACCOUNT_KEY]=credential;reads.length=0;requests.length=0;
      assert.equal((await send(online.id)).ok,true);
      assert.equal(urls.at(-1),online.url+'#page=45');
      assert.equal((await send(local.id)).ok,true);
      assert.equal(urls.at(-1),local.url+'#page=45');
      assert.deepEqual(requests,[]);
      assert.ok(!reads.includes(CLOUD_KEY),'signed-out open must skip settings and progress state');
      assert.ok(!reads.includes('ornaPdfStorageV1'),'signed-out open must skip cloud storage state');
    }
  }finally{globalThis.fetch=originalFetch;}
});

test('settings alarm refreshes independently; stale cached off never runs progress or signing',async()=>{
  const book={id:'b',tracked:true,kind:'pdf',type:'online',url:'https://example.test/off.pdf',progress:{page:7}};
  const data={books:[book],shelves:[{id:'reading',name:'未分类'}],[ACCOUNT_KEY]:{token:'a'.repeat(43),expiresAt:Date.now()+1e6}};
  const calls=[],opened=[],alarms=new Map();
  let mode='off';const original=globalThis.fetch;
  globalThis.fetch=async url=>{calls.push(url.split('/').at(-1));if(url.endsWith('/settings'))return Response.json({user_id:'u',sync_mode:mode,updated_at:mode==='off'?1:2});if(url.endsWith('/pull'))return Response.json({records:[]});assert.fail('unexpected '+url);};
  globalThis.chrome={storage:{local:fixtureStorage(data)},permissions:{onAdded:event(),contains:async()=>false},extension:{isAllowedFileSchemeAccess:async()=>false},alarms:{create:async(n,o)=>alarms.set(n,o),onAlarm:event()},runtime:{id:'test',getURL:p=>'chrome-extension://test/'+p,onMessage:event(),onInstalled:event(),onStartup:event()},tabs:{onUpdated:event(),onActivated:event(),onRemoved:event(),query:async()=>[],create:async({url})=>opened.push(url)}};
  try{
    await import('../src/background.js?settings-alarm');
    const send=type=>new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'orna-cloud',type},{id:'test',url:'chrome-extension://test/src/library.html'},resolve));
    const open=()=>new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'weblibrary',type:'open-record',bookId:'b'},{},resolve));
    assert.equal((await send('status')).state,'disabled');
    assert.equal(alarms.get('orna-cloud-settings').periodInMinutes,0.5);
    data[CLOUD_KEY].settingsCheckedAt=0;calls.length=0;
    assert.equal((await open()).ok,true);assert.deepEqual(calls,[]);
    assert.equal(opened.at(-1),book.url+'#page=7');
    mode='orna_cloud';chrome.alarms.onAlarm.emit({name:'orna-cloud-settings'});
    for(let i=0;i<100&&data[CLOUD_KEY].mode!=='orna_cloud';i++)await new Promise(r=>setTimeout(r,10));
    assert.deepEqual(calls,['settings']);assert.equal(data[CLOUD_KEY].mode,'orna_cloud');
    await send('status');assert.deepEqual(calls,['settings']);
    calls.length=0;assert.equal((await open()).ok,true);assert.deepEqual(calls,['pull']);
  }finally{globalThis.fetch=original;}
});

test('missing account settings opens locally without waiting for a blocked settings service',async()=>{
  const book={id:'b',tracked:true,kind:'pdf',type:'online',url:'https://example.test/initial.pdf',progress:{version:2,page:9,updatedAt:1}};
  const data={books:[book],shelves:[{id:'reading',name:'未分类'}],[ACCOUNT_KEY]:{token:'a'.repeat(43),expiresAt:Date.now()+1e6}};
  const opened=[],calls=[];let release;
  const gate=new Promise(r=>release=r),original=globalThis.fetch;
  globalThis.fetch=async(url)=>{calls.push(url);assert.ok(url.endsWith('/settings'));await gate;return Response.json({user_id:'u',sync_mode:'off',updated_at:1});};
  globalThis.chrome={storage:{local:fixtureStorage(data)},permissions:{onAdded:event(),contains:async()=>false},extension:{isAllowedFileSchemeAccess:async()=>false},alarms:{create:async()=>{},onAlarm:event()},runtime:{onMessage:event(),onInstalled:event(),onStartup:event()},tabs:{onUpdated:event(),onActivated:event(),onRemoved:event(),query:async()=>[],create:async({url})=>opened.push(url)}};
  try{
    await import('../src/background.js?missing-settings-local-first');
    const open=new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'weblibrary',type:'open-record',bookId:'b'},{},resolve));
    const result=await Promise.race([open,new Promise(resolve=>setTimeout(()=>resolve({timeout:true}),500))]);
    assert.equal(result.ok,true);assert.deepEqual(opened,[book.url+'#page=9']);
    release();
    for(let i=0;i<100&&data[CLOUD_KEY]?.mode!=='off';i++)await new Promise(r=>setTimeout(r,10));
    assert.equal(data[CLOUD_KEY].mode,'off');assert.equal(calls.length,1);
  }finally{release();globalThis.fetch=original;}
});

test('first open on a new device restores remote progress before native viewer when settings are not cached',async()=>{
  const book={id:'b',tracked:true,kind:'pdf',type:'online',url:'https://example.test/new-device.pdf'};
  const key=await recordKey('u',book);
  const data={books:[book],shelves:[{id:'reading',name:'未分类'}],coverStatuses:{b:{state:'ready'}},[ACCOUNT_KEY]:{token:'a'.repeat(43),expiresAt:Date.now()+1e6}};
  const calls=[],opened=[],original=globalThis.fetch;
  globalThis.fetch=async(url,options)=>{
    calls.push(url.split('/').at(-1));
    if(url.endsWith('/settings'))return Response.json({user_id:'u',sync_mode:'orna_cloud',updated_at:1});
    if(url.endsWith('/pull')){assert.deepEqual(JSON.parse(options.body),{keys:[key]});return Response.json({records:[{key,page:7,revision:1}]});}
    assert.fail('unexpected request '+url);
  };
  globalThis.chrome={storage:{local:fixtureStorage(data)},permissions:{onAdded:event(),contains:async()=>false},extension:{isAllowedFileSchemeAccess:async()=>false},alarms:{create:async()=>{},onAlarm:event()},runtime:{onMessage:event(),onInstalled:event(),onStartup:event()},tabs:{onUpdated:event(),onActivated:event(),onRemoved:event(),query:async()=>[],create:async({url})=>opened.push(url)}};
  try{
    await import('../src/background.js?first-device-resume');
    const open=()=>new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'weblibrary',type:'open-record',bookId:'b'},{},resolve));
    assert.equal((await open()).ok,true);
    assert.equal(opened.at(-1),book.url+'#page=7');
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
  const data={books:[],shelves:[{id:'reading',name:'未分类'}],[ACCOUNT_KEY]:{token:'a'.repeat(43),expiresAt:Date.now()+100000}};
  const urls=[],originalFetch=globalThis.fetch;
  globalThis.fetch=async(url,options)=>{
    if(url.endsWith('/settings'))return Response.json({user_id:'user',sync_mode:'orna_cloud',updated_at:1,sync_local_pdfs:true,store_online_pdfs:false});
    if(url.endsWith('/library/list'))return Response.json({records:[row],next_cursor:1,has_more:false});
    if(url.endsWith('/progress/pull')){assert.deepEqual(JSON.parse(options.body),{keys:[key]});return Response.json({records:[{key,page:86,revision:1}]});}
    if(url.endsWith('/pdf/'+row.key))return Response.json({status:'stored'});
    if(url.endsWith('/open-direct'))return Response.json({url:signed});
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
    await import('../src/background.js?restore-local-pdf');
    const send=type=>new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'orna-cloud',type},{id:'test',url:'chrome-extension://test/src/library.html'},resolve));
    assert.equal((await send('sync')).syncState,'success');
    assert.equal(data.books[0].url,'');assert.equal(data.books[0].progress.page,86);
    const result=await new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'weblibrary',type:'open-record',bookId:data.books[0].id},{},resolve));
    assert.equal(result.ok,true,result.error);
    assert.equal(urls.at(-1),signed+'#page=86');
    assert.equal(data.books[0].url,'');assert.equal(data.books[0].cloudLocalId,localId);
    assert.ok(data.books[0].cloudReader.path);
    const credentialBefore=data[ACCOUNT_KEY];
    delete data[ACCOUNT_KEY];
    const missing=await new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'weblibrary',type:'open-record',bookId:data.books[0].id},{},resolve));
    assert.equal(missing.ok,false);
    assert.equal(missing.error,'本地源路径和云端 PDF 均不可用。');
    assert.equal(urls.length,1);
    data[ACCOUNT_KEY]=credentialBefore;
    // The original device retains its local file, even after a successful
    // cloud read and a subsequent logout or expired account session.
    const originalPath='file:///tmp/original.pdf';
    data.books[0].url=originalPath;
    for(const credential of [undefined,{token:'a'.repeat(43),expiresAt:Date.now()-1}]){
      data[ACCOUNT_KEY]=credential;
      globalThis.fetch=async()=>assert.fail('signed-out local read must not request cloud services');
      const opened=await new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'weblibrary',type:'open-record',bookId:data.books[0].id},{},resolve));
      assert.equal(opened.ok,true,opened.error);
      assert.equal(urls.at(-1),originalPath+'#page=86');
      assert.equal(data.books[0].type,'local');
      assert.equal(data.books[0].cloudLocalId,localId);
    }
  }finally{globalThis.fetch=originalFetch;}
});

test('enabling local PDF storage starts upload from settings alarm without a full-sync alarm',async()=>{
  const id=crypto.randomUUID(),userId='local-toggle';
  const book={id,cloudLocalId:id,tracked:true,kind:'pdf',type:'local',url:'file:///tmp/%E5%AE%89%E9%98%B3%20120.pdf',title:'Local PDF',firstOpenedAt:100,lastOpenedAt:100,shelfId:'reading',readingStatus:'unread'};
  const payload={kind:'record',source:'local_pdf',url:book.url,local_id:id,content_hash:null,title:book.title,category_id:null,reading_status:'unread',created_at:100};
  const key=await libraryKey(userId,payload),row={key,payload,revision:1,sequence:1,mutation_id:crypto.randomUUID(),updated_at:100};
  const data={books:[book],shelves:[{id:'reading',name:'未分类'}],coverStatuses:{[id]:{state:'ready'}},[ACCOUNT_KEY]:{token:'a'.repeat(43),expiresAt:Date.now()+100000},ornaCloudLibraryV1:{userId,mode:'orna_cloud',cursor:1,known:{[key]:row},deletes:{},pending:{},consentRequired:false,settingsUpdatedAt:1}};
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
    await import('../src/background.js?enable-local-storage-upload');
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

test('Safari signed native reader uses original cloud progress key, syncs and reopens at the saved page',async()=>{
  const book={id:'a',tracked:true,kind:'pdf',type:'online',url:'https://example.test/book.pdf',progress:{version:2,page:8,updatedAt:1}};
  const data={books:[book],shelves:[{id:'reading',name:'未分类'}],[ACCOUNT_KEY]:{token:'a'.repeat(43),expiresAt:Date.now()+100000},coverStatuses:{a:{state:'ready'}}};
  const key=await recordKey('user',book),archiveKey=await libraryKey('user',{kind:'record',source:'online_pdf',url:book.url});
  const path='https://'+'a'.repeat(32)+'.r2.cloudflarestorage.com/orna-storage/user/'+archiveKey+'/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/book.pdf';
  let signature=0,page=8,revision=1,tab,pushes=0;
  const originalFetch=globalThis.fetch,originalChrome=globalThis.chrome,navigatorDescriptor=Object.getOwnPropertyDescriptor(globalThis,'navigator');
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{userAgent:'Macintosh Version/26.3 Safari/605.1.15'}});
  globalThis.fetch=async(url,options)=>{
    if(url.endsWith('/settings'))return Response.json({user_id:'user',sync_mode:'orna_cloud',updated_at:1,store_online_pdfs:true,online_pdf_preference:'cloud'});
    if(url.endsWith('/library/list'))return Response.json({error:'library_consent_required'},{status:403});
    if(url.endsWith('/open-direct'))return Response.json({url:path+'?X-Amz-Signature='+(++signature===1?'b':'c').repeat(64)});
    if(url.endsWith('/pull')){assert.deepEqual(JSON.parse(options.body),{keys:[key]});return Response.json({records:[{key,page,revision}]});}
    if(url.endsWith('/push')){
      const {changes}=JSON.parse(options.body);assert.equal(changes.length,1);assert.equal(changes[0].key,key);assert.equal(changes[0].base_revision,revision);
      page=changes[0].page;revision++;pushes++;
      return Response.json({results:[{key,status:'applied',record:{key,page,revision}}]});
    }
    assert.fail('unexpected network request '+url);
  };
  globalThis.chrome={storage:{local:fixtureStorage(data)},permissions:{onAdded:event(),contains:async()=>false},alarms:{create:async()=>{},onAlarm:event()},runtime:{id:'test',getURL:p=>'safari-web-extension://test/'+p,onMessage:event(),onInstalled:event(),onStartup:event()},tabs:{onUpdated:event(),onActivated:event(),onRemoved:event(),query:async()=>tab?[tab]:[],get:async()=>tab,create:async({url})=>{tab={id:7,windowId:2,url,active:true,status:'complete'};return tab;}}};
  try{
    await import('../src/background.js?safari-signed-native');
    const send=(message,sender={})=>new Promise(resolve=>chrome.runtime.onMessage.emit(message,sender,resolve));
    const popup={id:'test',url:'safari-web-extension://test/src/popup.html'};
    const action=(type,params={})=>send({namespace:'weblibrary',type,...params},popup);
    await send({namespace:'orna-cloud',type:'status'},{id:'test',url:'safari-web-extension://test/src/library.html'});
    assert.equal((await action('open-record',{bookId:'a'})).ok,true);
    assert.ok(tab.url.endsWith('#page=8'));assert.equal(data.books[0].url,book.url);
    const resolved=await action('resolve-pdf-reader',{tabId:7,expectedUrl:tab.url});
    assert.equal(resolved.reader.bookId,'a');
    const progress=data.books[0].progress;
    const saved=await send({namespace:'orna-safari-progress',type:'confirm-page',bookId:'a',page:12,pageCount:17,expectedRevision:progress.updatedAt,expectedPage:progress.page,readerScope:resolved.reader.scope},{id:'test',frameId:0,url:tab.url,tab});
    assert.equal(saved.ok,true);assert.equal(data.books[0].progress.page,12);
    // Closing the reader flushes the same cloud lifecycle used by Chromium.
    tab=null;chrome.tabs.onRemoved.emit(7);
    for(let i=0;i<100&&page!==12;i++)await new Promise(r=>setTimeout(r,20));
    assert.equal(page,12);assert.equal(pushes,1);
    assert.equal((await action('open-record',{bookId:'a'})).ok,true);
    assert.equal(tab.url,path+'?X-Amz-Signature='+'c'.repeat(64)+'#page=12');
    assert.equal(data.books.length,1);assert.equal(data.books[0].url,book.url);
    delete data[ACCOUNT_KEY];
    assert.equal((await action('resolve-pdf-reader',{tabId:7,expectedUrl:tab.url})).reader,null);
  }finally{globalThis.fetch=originalFetch;globalThis.chrome=originalChrome;Object.defineProperty(globalThis,'navigator',navigatorDescriptor);}
});
