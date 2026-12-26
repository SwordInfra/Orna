import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {registerHooks} from 'node:module';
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
async function open(t,{source=cloud,grant=account,state=record,leaseAccess=grant.accessId,failDownload=false}={}){
  const entry=new URL('../src/reader/entry.mjs',import.meta.url);
  const dom=new JSDOM(await readFile(new URL('./reader.html',entry),'utf8'),{url:'https://reader.test/',pretendToBeVisual:true});
  const {window}=dom,{document}=window;
  const changes=event(),messages=event(),requests=[],commands=[];
  const result={document,requests,commands,changes,grant,streamCalls:0,leaseChanges:event()};
  const streamUrl='blob:one-use-stream';
  const chrome={
    mimeHandler:{getStreamInfo:async()=>{
      result.streamCalls++;
      return {tabId:7,mimeType:'application/pdf',originalUrl:source,streamUrl,embedded:false};
    }},
    tabs:{get:async id=>({id,url:source})},i18n:{getUILanguage:()=>'en'},
    storage:{local:{get:async()=>({})},onChanged:changes},
    runtime:{id:'extension',getURL:path=>'chrome-extension://extension/'+path,onMessage:messages,
      sendMessage:async message=>{
        commands.push(message);
        if(message.type==='authorize')return result.grant;
        if(message.type==='reader-state')return state;
        return {ok:true,items:[]};
      }}
  };
  result.probe=(type,tabId=7)=>{
    let response;
    messages.emit({namespace:'orna-reader',type,tabId},{id:chrome.runtime.id},value=>{response=value;});
    return response;
  };
  result.lease={accessId:leaseAccess,onChanged:result.leaseChanges,dispose(){result.disposed=true;}};
  result.openDocument=async bytes=>{
    result.bytes=new TextDecoder().decode(bytes);
    return {pdf:{numPages:9,fingerprints:['fixture']},async close(){result.closed=true;}};
  };
  result.installView=options=>{
    result.view=options;
    options.onFirstPaint();
    return {ready:Promise.resolve(),close(){}};
  };
  const fetch=async(url,options)=>{
    requests.push({url,options});
    if(failDownload)throw Error('Failed request '+url);
    return new Response(url===streamUrl?'stream':'archive');
  };
  const stubs={
    '../application-library.mjs':'export const openApplicationLibrary=async()=>globalThis.fixture.lease;',
    '../../vendor/pdf.mjs':'export const GlobalWorkerOptions={};',
    './document.mjs':'export const openReaderDocument=(...args)=>globalThis.fixture.openDocument(...args);',
    './view.mjs':'export const installReaderView=(...args)=>globalThis.fixture.installView(...args);'
  };
  const hooks=registerHooks({resolve(specifier,context,next){
    if(context.parentURL?.startsWith(entry.href)&&Object.hasOwn(stubs,specifier)){
      return {url:'data:text/javascript,'+encodeURIComponent(stubs[specifier]),shortCircuit:true};
    }
    return next(specifier,context);
  }});
  const globals={fixture:result,chrome,document,fetch,AbortController:window.AbortController,
    sessionStorage:window.sessionStorage,addEventListener:window.addEventListener.bind(window)};
  const previous=Object.getOwnPropertyDescriptors(globalThis);
  Object.assign(globalThis,globals);
  t.after(()=>{
    window.dispatchEvent(new window.Event('pagehide'));window.close();hooks.deregister();
    for(const name of Object.keys(globals))if(previous[name])Object.defineProperty(globalThis,name,previous[name]);else delete globalThis[name];
  });
  await import(entry.href+'?fixture='+crypto.randomUUID());
  return result;
}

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
  const states=f.commands.filter(m=>m.type==='reader-state');
  assert.equal(states.length,1);
  assert.equal(states[0].sourceUrl,cloud);
  assert.equal(states[0].accessId,account.accessId);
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
