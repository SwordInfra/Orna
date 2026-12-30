import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {registerHooks} from 'node:module';
import {runInNewContext} from 'node:vm';
import {JSDOM} from 'jsdom';
import {ACCOUNT_EPOCH_KEY} from '../src/account-client.mjs';

const key='k'.repeat(43);
const cloud='https://swordlab.dev/orna/pdf/'+key+'.pdf';
const signed='https://swordlab.dev/api/orna/v1/pdf/'+key+'/content?ticket=one.use.only';
const r2='https://'+'a'.repeat(32)+'.r2.cloudflarestorage.com/orna-storage/user/'+key+'/'+crypto.randomUUID()+'/file.pdf?X-Amz-Signature='+'b'.repeat(64);
const record={ok:true,tracked:true,recordId:'book',createdAt:10,page:3,title:'Saved PDF',sourceKind:'cloud',downloadUrl:signed};
const account={allowed:true,signedIn:true,accessId:'active-session'};
const event=()=>{
  const callbacks=new Set();
  return {addListener:fn=>callbacks.add(fn),removeListener:fn=>callbacks.delete(fn),emit:(...args)=>{for(const fn of callbacks)fn(...args);}};
};

// Load the real page bootstrap with a disposable DOM. Stub PDF.js, the canvas
// view and account storage only. Neither an account nor a server is contacted.
async function open(t,{source=cloud,grant=account,state=record,leaseAccess=grant.accessId,failDownload=false,
  permitted=true,fallbackState,outerUrl=source,wrapper=true,startWorker,closeDuringStream=false,download}={}){
  const entry=new URL('../src/reader/entry.mjs',import.meta.url);
  const dom=new JSDOM(await readFile(new URL('./reader.html',entry),'utf8'),{url:'https://reader.test/',pretendToBeVisual:true});
  const {window}=dom,{document}=window;
  const changes=event(),messages=event(),requests=[],commands=[];
  const outer=new JSDOM('<body></body>',{url:outerUrl}).window;
  const root=wrapper?outer.document.body.attachShadow({mode:'closed'}):null;
  if(root)root.innerHTML='<iframe type="application/pdf" internalid="browser"></iframe>';
  const book={id:'book',firstOpenedAt:10,tracked:true,url:source.split('#')[0],title:state.title};
  const result={document,requests,commands,changes,grant,streamCalls:0,leaseChanges:event(),state,book,outer,injections:[],prompts:0};
  const streamUrl='blob:one-use-stream';
  const chrome={
    permissions:{contains:async()=>permitted,request(){result.prompts++;}},
    extension:{isAllowedFileSchemeAccess:async()=>permitted},
    scripting:{async executeScript(options){
      const {func,args}=options;
      result.injections.push(options);
      // Like scripting.executeScript, run a copy with no access to the Reader's closure.
      const dom={openOrClosedShadowRoot:host=>host===outer.document.body?root:null};
      const run=runInNewContext('('+func+')',{document:outer.document,location:outer.location,window:outer,chrome:{dom}});
      return [{frameId:0,documentId:'outer-pdf',result:run(...args)}];
    }},
    mimeHandler:{getStreamInfo:async()=>{
      result.streamCalls++;
      if(closeDuringStream)window.dispatchEvent(new window.Event('pagehide'));
      return {tabId:7,mimeType:'application/pdf',originalUrl:source,streamUrl,embedded:false};
    }},
    tabs:{get:async id=>({id,url:source})},i18n:{getUILanguage:()=>'en'},
    storage:{local:{get:async()=>({})},onChanged:changes},
    runtime:{id:'extension',getURL:path=>'chrome-extension://extension/'+path,onMessage:messages,
      sendMessage:async message=>{
        commands.push(message);
        if(message.type==='authorize')return result.grant;
        if(message.type==='reader-open')return {...result.state,grant:result.grant};
        if(message.type==='reader-state')return fallbackState??result.state;
        return {ok:true,items:[]};
      }}
  };
  result.probe=(type,tabId=7)=>{
    let response;
    messages.emit({namespace:'orna-reader',type,tabId},{id:chrome.runtime.id},value=>{response=value;});
    return response;
  };
  result.lease={accessId:leaseAccess,onChanged:result.leaseChanges,get:async()=>({'book:book':result.book}),dispose(){result.disposed=true;}};
  result.openDocument=async (bytes,{getDocument})=>{
    result.usedWorker=getDocument({data:bytes})?.worker;
    if(bytes.read)result.range=bytes;
    else result.bytes=new TextDecoder().decode(bytes);
    return {pdf:{numPages:9,fingerprints:['fixture']},async close(){result.closed=true;}};
  };
  result.installView=options=>{
    result.view=options;
    assert.ok(!commands.some(m=>m.type==='reader-painted'));
    options.onFirstPaint();
    assert.ok(!commands.some(m=>m.type==='reader-painted'));
    return {ready:Promise.resolve().then(()=>options.onPresented()),close(){},attachHighlights(bridge){options.highlights=bridge;}};
  };
  const fetch=async(url,options)=>{
    await new Promise(resolve=>setImmediate(resolve));
    result.workerDuringFetch=result.worker;
    requests.push({url,options});
    if(download)return download(url,options);
    if(failDownload)throw Error('Failed request '+url);
    return new Response(url===streamUrl?'stream':'archive');
  };
  const stubs={
    '../application-library.mjs':'export const openApplicationLibrary=async()=>globalThis.fixture.lease;',
    '../../vendor/pdf.mjs':`export const GlobalWorkerOptions={}, getDocument=o=>o;
      export class PDFWorker {
        constructor({port}={}){this.port=port;globalThis.fixture.worker=this;this.promise=Promise.resolve();}
        destroy(){this.destroyed=(this.destroyed||0)+1;}
      }`,
    './document.mjs':'export const openReaderDocument=(...args)=>globalThis.fixture.openDocument(...args);',
    './view.mjs':'export const installReaderView=(...args)=>globalThis.fixture.installView(...args);'
  };
  const hooks=registerHooks({resolve(specifier,context,next){
    const parser=new URL('./parser.mjs',entry);
    if(context.parentURL?.startsWith(entry.href)&&specifier==='./parser.mjs')
      return {url:parser.href+'?fixture='+crypto.randomUUID(),shortCircuit:true};
    if((context.parentURL?.startsWith(entry.href)||context.parentURL?.startsWith(parser.href))&&Object.hasOwn(stubs,specifier)){
      return {url:'data:text/javascript,'+encodeURIComponent(stubs[specifier]),shortCircuit:true};
    }
    return next(specifier,context);
  }});
  const globals={fixture:result,chrome,document,fetch,AbortController:window.AbortController,
    sessionStorage:window.sessionStorage,addEventListener:window.addEventListener.bind(window)};
  if(startWorker)globals.Worker=class {
    constructor(url,options){
      result.port=this;this.url=url;this.type=options.type;this.stops=0;
      queueMicrotask(()=>startWorker(this));
    }
    terminate(){this.stops++;}
  };
  const previous=Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis,globals);
  t.after(()=>{
    window.dispatchEvent(new window.Event('pagehide'));window.close();outer.close();hooks.deregister();
    for(const name of Object.keys(globals))if(previous[name])Object.defineProperty(globalThis,name,previous[name]);else delete globalThis[name];
  });
  await import(entry.href+'?fixture='+crypto.randomUUID());
  return result;
}

const settled=()=>new Promise(resolve=>setImmediate(resolve));

const offered={...record,cacheVersion:'v'.repeat(42)+'A',cacheTicket:'expired'};
const block=1024*1024;
function expiredDownload(url,{headers}){
  if(headers.Range==='bytes=0-1048575')return new Response(new Uint8Array(block),{
    status:206,headers:{ETag:'"fixed"','Content-Range':'bytes 0-1048575/1048577'}});
  assert.equal(headers.Range,'bytes=1048576-1048576');
  if(url===r2)return new Response(null,{status:403});
  return new Response('x',{status:206,headers:{ETag:'"fixed"','Content-Range':'bytes 1048576-1048576/1048577'}});
}
test('refresh a signed range URL only for the same live object and version',async t=>{
  const state={...record,downloadUrl:r2,cacheVersion:offered.cacheVersion};
  const renewed=r2.replace('b'.repeat(64),'c'.repeat(64));
  const f=await open(t,{state,download:expiredDownload,fallbackState:{...state,downloadUrl:renewed}});
  assert.equal(f.range.chunkSize,block);
  assert.equal(f.range.length,block+1);
  assert.deepEqual(f.requests.map(r=>r.url),[r2]);
  assert.deepEqual(await f.range.read(block,block+1),Uint8Array.of(120));
  assert.deepEqual(f.requests.map(r=>r.url),[r2,r2,renewed]);
  assert.equal(f.commands.filter(m=>m.type==='reader-state').length,1);
  f.book.tracked=false;
  await assert.rejects(f.range.read(block,block+1));
  assert.equal(f.requests.length,3);
});
for(const [field,change] of [
  ['object path',{downloadUrl:r2.replace('file.pdf','other.pdf')}],
  ['version',{cacheVersion:'n'.repeat(43)}],
  ['provider',{downloadUrl:signed}]
]){
  test('reject a renewed range grant with a changed '+field,async t=>{
    const state={...record,downloadUrl:r2,cacheVersion:offered.cacheVersion};
    const f=await open(t,{state,download:expiredDownload,fallbackState:{...state,...change}});
    await assert.rejects(f.range.read(block,block+1));
    assert.deepEqual(f.requests.map(r=>r.url),[r2,r2]);
  });
}
test('closing before stream discovery prevents an opening request',async t=>{
  const f=await open(t,{closeDuringStream:true});
  assert.equal(f.streamCalls,1);
  assert.equal(f.commands.length,0);
  assert.equal(f.requests.length,0);
});

for(const invalid of [false,true])test('a queued cache reply requires a matching local session, invalid='+invalid,async t=>{
  const state={...offered},requests=[];
  const controller={postMessage(data,[port]){
    requests.push(data);
    state.cacheTicket=data.nonce;
    port.postMessage({bytes:new TextEncoder().encode('cached document')});
    port.close();
  }};
  const previous=Object.getOwnPropertyDescriptor(navigator,'serviceWorker');
  Object.defineProperty(navigator,'serviceWorker',{configurable:true,value:{controller}});
  t.after(()=>{if(previous)Object.defineProperty(navigator,'serviceWorker',previous);else delete navigator.serviceWorker;});
  const f=await open(t,{state,leaseAccess:invalid?'another account':account.accessId});
  assert.equal(requests.length,1);
  assert.equal(requests[0].type,'orna-reader-connect');
  assert.equal(f.commands.find(m=>m.type==='reader-open').cacheNonce,requests[0].nonce);
  assert.equal(f.requests.length,0);
  assert.equal(f.bytes,invalid?undefined:'cached document');
  assert.ok(!f.commands.some(m=>m.type==='reader-state'));
});

test('a lost cache port needs a fresh bound grant before retrying the local lookup',async t=>{
  const f=await open(t,{state:offered,fallbackState:{...offered,downloadUrl:r2}});
  assert.equal(f.commands.filter(m=>m.type==='reader-state').length,1);
  assert.deepEqual(f.requests.map(r=>r.url),[r2]);
  assert.equal(f.bytes,'archive');
});

for(const change of [{tracked:false},{recordId:'other'},{createdAt:11},{cacheVersion:'new'},{downloadUrl:cloud}]){
  test('a lost cache port cannot retry after a change to '+Object.keys(change)[0],async t=>{
    const f=await open(t,{state:offered,fallbackState:{...offered,...change}});
    assert.equal(f.commands.filter(m=>m.type==='reader-state').length,1);
    assert.equal(f.requests.length,0);
    assert.equal(f.bytes,undefined);
  });
}

test('prepares a single local parser during download and releases it after close',async t=>{
  const f=await open(t);
  assert.deepEqual(f.commands.filter(m=>m.type==='reader-painted'),[{
    namespace:'weblibrary',type:'reader-painted',sourceUrl:cloud,recordId:record.recordId,
    accessId:account.accessId,createdAt:record.createdAt
  }]);
  assert.ok(f.workerDuringFetch);
  assert.equal(f.usedWorker,f.workerDuringFetch);
  assert.equal(f.worker.destroyed,undefined);
  f.document.defaultView.dispatchEvent(new f.document.defaultView.Event('pagehide'));
  await settled();
  assert.equal(f.closed,true);
  assert.equal(f.worker.destroyed,1);
});

test('adopts the packaged worker only after its typed-array handshake and releases the port once',async t=>{
  const f=await open(t,{startWorker:port=>port.onmessage({data:{
    sourceName:'worker',targetName:'main',action:'ready',data:new Uint8Array(1)
  }})});
  assert.equal(f.port.url,'chrome-extension://extension/vendor/pdf.worker.mjs');
  assert.equal(f.port.type,'module');
  assert.equal(f.usedWorker.port,f.port);
  assert.equal(f.port.onmessage,null);
  assert.equal(f.port.stops,0);
  f.document.defaultView.dispatchEvent(new f.document.defaultView.Event('pagehide'));
  await settled();
  assert.equal(f.port.stops,1);
  assert.equal(f.worker.destroyed,1);
});

test('a failed worker bootstrap falls back to PDF.js without repeating the authorized download',async t=>{
  const f=await open(t,{startWorker:port=>port.onerror()});
  assert.equal(f.port.stops,1);
  assert.equal(f.usedWorker.port,undefined);
  assert.equal(f.requests.length,1);
  assert.equal(f.bytes,'archive');
});

test('a silent worker times out and falls back without repeating the download',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const f=await open(t,{startWorker:()=>t.mock.timers.tick(3000)});
  assert.equal(f.port.stops,1);
  assert.equal(f.usedWorker.port,undefined);
  assert.equal(f.requests.length,1);
  assert.equal(f.bytes,'archive');
});

test('a malformed worker reply cannot be accepted as a usable PDF.js port',async t=>{
  const f=await open(t,{startWorker:port=>port.onmessage({data:{
    sourceName:'worker',targetName:'main',action:'ready',data:{}
  }})});
  assert.equal(f.usedWorker.port,undefined);
  assert.equal(f.port.stops,1);
});

test('authorization failure terminates a still starting worker without scheduling a fallback',async t=>{
  const f=await open(t,{grant:{allowed:false},startWorker:()=>{}});
  await settled();
  assert.equal(f.port.stops,1);
  assert.equal(f.port.onmessage,null);
  assert.equal(f.worker,undefined);
  assert.equal(f.requests.length,0);
});

test('a visible cloud Reader reports a return only after painting and while open',async t=>{
  const f=await open(t);
  const visits=()=>f.commands.filter(m=>m.type==='reader-painted').length;
  const visibility=value=>{
    Object.defineProperty(f.document,'visibilityState',{configurable:true,value});
    f.document.dispatchEvent(new f.document.defaultView.Event('visibilitychange'));
  };
  visibility('hidden');
  assert.equal(visits(),1);
  visibility('visible');
  assert.equal(visits(),2);
  f.document.defaultView.dispatchEvent(new f.document.defaultView.Event('pagehide'));
  visibility('visible');
  assert.equal(visits(),2);
});

test('a failed download releases the prepared parser without opening a document',async t=>{
  const f=await open(t,{failDownload:true});
  await settled();
  assert.ok(!f.commands.some(m=>m.type==='reader-painted'));
  assert.equal(f.workerDuringFetch?.destroyed,1);
  assert.equal(f.bytes,undefined);
});

test('the Reader can script an authorized document without a blanket host grant',async()=>{
  const manifest=JSON.parse(await readFile(new URL('../manifest.json',import.meta.url),'utf8'));
  assert.ok(manifest.permissions.includes('scripting'));
  assert.ok(!manifest.host_permissions.some(pattern=>['<all_urls>','*://*/*','http://*/*','https://*/*'].includes(pattern)));
});

test('only the authorized MIME document receives a private shelf title and later renames',async t=>{
  const f=await open(t);
  await settled();
  assert.equal(f.outer.document.title,record.title);
  assert.equal(f.outer.location.href,cloud);
  const first=f.injections[0];
  assert.deepEqual(first.target,{tabId:7,frameIds:[0]});
  assert.equal(first.world,'ISOLATED');
  assert.equal(first.injectImmediately,true);
  f.book.title='新书名';
  f.leaseChanges.emit({'book:book':{newValue:{...f.book,title:'untrusted notification'}}});
  await settled();
  assert.equal(f.outer.document.title,f.book.title);
  assert.equal(f.document.title,f.book.title);
  assert.deepEqual(f.injections[1].target,{tabId:7,documentIds:['outer-pdf']});
  assert.equal(f.requests.length,1);
  assert.equal(f.commands.filter(m=>m.type==='reader-open').length,1);
  assert.ok(!JSON.stringify(f.commands).includes(f.book.title));
  assert.ok(!JSON.stringify(f.injections).includes(signed));
  f.grant={...account,accessId:'new-session'};
  f.changes.emit({[ACCOUNT_EPOCH_KEY]:{}},'local');
  await settled();
  assert.equal(f.outer.document.title,'Orna Reader');
  assert.equal(f.document.title,'Orna Reader');
  assert.equal(f.prompts,0);
});

test('a pending shelf lookup cannot republish a title after the account changed',async t=>{
  const f=await open(t);
  await settled();
  let release;
  f.lease.get=()=>new Promise(resolve=>{release=resolve;});
  f.leaseChanges.emit({'book:book':{newValue:{...f.book,title:'Stale title'}}});
  f.grant={allowed:false};
  f.changes.emit({[ACCOUNT_EPOCH_KEY]:{}},'local');
  await settled();
  release({'book:book':{...f.book,title:'Stale title'}});
  await settled();
  assert.equal(f.outer.document.title,'Orna Reader');
  assert.ok(!JSON.stringify(f.injections).includes('Stale title'));
});

test('an authorized temporary PDF follows enrollment without a reload and never adopts a replacement record',async t=>{
  const source='https://example.test/Manual.pdf?token=private#page=3';
  const f=await open(t,{source,state:{ok:true,tracked:false}});
  await settled();
  assert.equal(f.outer.document.title,'Manual');
  f.book.title='Selected title';
  f.state={ok:true,tracked:true,recordId:f.book.id,createdAt:f.book.firstOpenedAt,title:f.book.title};
  assert.deepEqual(f.probe('mime-enrolled'),{accepted:true});
  await settled();
  assert.equal(f.outer.document.title,f.book.title);
  assert.equal(f.requests.length,1);
  f.book={...f.book,firstOpenedAt:25,title:'Replacement'};
  f.leaseChanges.emit({'book:book':{newValue:f.book}});
  await settled();
  assert.equal(f.outer.document.title,'Manual');
  assert.equal(f.outer.location.href,source);
});

test('an authorized file uses its saved name and follows a library rename',async t=>{
  const source='file:///home/user/Some%20file.pdf#page=4';
  const f=await open(t,{source,grant:{...account,signedIn:false},state:{...record,downloadUrl:undefined,sourceKind:undefined}});
  await settled();
  assert.equal(f.outer.document.title,record.title);
  f.book.title='New local name';
  f.leaseChanges.emit({'book:book':{newValue:f.book}});
  await settled();
  assert.equal(f.outer.document.title,f.book.title);
  assert.equal(f.outer.location.href,source);
});

for(const [scenario,options] of [
  ['without site access',{permitted:false}],
  ['without file access',{source:'file:///book.pdf',permitted:false}],
  ['on a new address',{outerUrl:'https://example.test/elsewhere'}],
  ['on an ordinary same-URL HTML page',{wrapper:false}]
])test('tab title is untouched '+scenario,async t=>{
  const f=await open(t,options);
  await settled();
  assert.equal(f.outer.document.title,'');
  if(options.permitted===false)assert.equal(f.injections.length,0);
  assert.ok(f.view);
  assert.equal(f.prompts,0);
});

test('the cloud MIME frame renders only the authorized document and answers for its own tab',async t=>{
  const f=await open(t);
  assert.equal(f.streamCalls,1);
  assert.equal(f.bytes,'archive');
  assert.equal(f.requests.length,1);
  const [{url,options}]=f.requests;
  assert.equal(url,signed);
  assert.deepEqual({...options,signal:undefined},{signal:undefined,credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer'});
  assert.equal(f.view.initialPage,3);
  assert.equal(f.view.chat.url,'');
  assert.equal(f.document.title,record.title);
  assert.deepEqual(f.probe('mime-binding'),{accessId:account.accessId,recordId:record.recordId,createdAt:record.createdAt});
  assert.equal(f.probe('mime-binding',8),undefined);
  assert.equal(f.probe('mime-source'),undefined);
  assert.equal(f.probe('mime-enrolled'),undefined);
  const {period,...sample}=f.probe('reading-sample');
  assert.ok(period);
  assert.deepEqual(sample,{tabId:7,accessId:account.accessId,recordId:record.recordId,createdAt:record.createdAt});
  assert.equal(f.probe('reading-sample',8),undefined);
  await f.view.highlights.remove('note');
  assert.ok(f.commands.some(m=>m.type==='reader-annotations'&&m.action==='remove'&&m.sourceUrl===cloud&&m.accessId===account.accessId));
  f.view.onPage(5);
  Object.defineProperty(f.document,'visibilityState',{value:'hidden'});
  f.document.dispatchEvent(new f.document.defaultView.Event('visibilitychange'));
  assert.ok(f.commands.some(m=>m.type==='reader-progress'&&m.sourceUrl===cloud&&m.page===5&&m.recordId===record.recordId));
  const states=f.commands.filter(m=>m.type==='reader-open');
  assert.equal(states.length,1);
  assert.equal(states[0].sourceUrl,cloud);
  assert.equal(Object.hasOwn(states[0],'accessId'),false);
  assert.ok(!f.commands.some(m=>m.type==='authorize'||m.type==='reader-state'));
  assert.ok(!JSON.stringify(f.commands).includes('blob:one-use-stream'));
  assert.ok(!JSON.stringify(f.commands).includes(signed));
  f.grant={...account,accessId:'different-session'};
  f.changes.emit({[ACCOUNT_EPOCH_KEY]:{}},'local');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.closed,true);
  assert.equal(f.disposed,true);
  assert.equal(f.probe('mime-binding'),undefined);
});

test('an object storage download keeps the cloud opening page and expires with the library grant',async t=>{
  const f=await open(t,{source:cloud+'#page=5',state:{...record,title:'',downloadUrl:r2}});
  assert.equal(f.view.source,cloud+'#page=5');
  assert.equal(f.document.title,'PDF');
  assert.equal(f.view.chat.url,'');
  f.leaseChanges.emit({libraryReset:true});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.closed,undefined);
  assert.deepEqual(f.requests.map(r=>r.url),[r2]);
  f.grant={allowed:false};
  f.leaseChanges.emit({libraryReset:true});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(f.closed,true);
  assert.equal(f.disposed,true);
  assert.equal(f.document.querySelector('#status button'),null);
});

for(const [scenario,options] of [
  ['guest',{grant:{...account,signedIn:false}}],
  ['unavailable session',{grant:{allowed:false}}],
  ['stale library',{leaseAccess:'other'}],
  ['missing record',{state:{ok:true,tracked:false}}],
  ['wrong source type',{state:{...record,sourceKind:'online'}}],
  ['malformed cloud entry',{source:cloud+'?bad'}],
  ['private ticket as tab URL',{source:signed}],
  ['lock page as download',{state:{...record,downloadUrl:cloud}}],
  ['nested cloud entry as download',{state:{...record,downloadUrl:cloud.replace('.pdf','/other.pdf')}}],
  ['wrong object storage key',{state:{...record,downloadUrl:r2.replace('/user/'+key+'/','/'+key+'/'+'A'.repeat(43)+'/')}}],
  ['another document',{state:{...record,downloadUrl:signed.replace(key,'a'.repeat(43))}}],
  ['failed private request',{failDownload:true}]
])test('a cloud entry cannot expose the lock page, a private URL or a fallback on '+scenario,async t=>{
  const f=await open(t,options);
  assert.equal(f.requests.length,options.failDownload?1:0);
  assert.equal(f.view,undefined);
  assert.equal(f.document.getElementById('status').dataset.stage,'error');
  assert.equal(f.document.querySelector('#status button'),null);
  assert.doesNotMatch(f.document.documentElement.textContent,/one\.use\.only|kkkkkkkk/);
  assert.equal(f.probe('mime-binding'),undefined);
  await settled();
  if(!options.failDownload)assert.equal(f.injections.length,0);
  assert.notEqual(f.outer.document.title,record.title);
});

test('ordinary browser stream errors still offer the native viewer',async t=>{
  const f=await open(t,{source:'https://example.test/book.pdf',grant:{allowed:false},failDownload:true});
  assert.deepEqual(f.requests.map(r=>r.url),['blob:one-use-stream']);
  assert.ok(f.document.querySelector('#status button'));
});

test('ordinary temporary PDFs keep the single browser stream when no library is available',async t=>{
  const f=await open(t,{source:'https://example.test/download?id=1',grant:{allowed:false}});
  assert.equal(f.bytes,'stream');
  assert.deepEqual(f.requests.map(r=>r.url),['blob:one-use-stream']);
  assert.equal(f.view.chat,false);
  assert.equal(f.view.highlights,undefined);
  assert.equal(f.probe('mime-binding'),undefined);
});
