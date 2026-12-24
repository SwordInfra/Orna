// Local-only packaged MV3 benchmark. One real loopback PDF and a temporary
// guest profile. The popup runs as a page so it can stay open after saving.
import {chromium} from 'playwright';
import {waitForAsync} from '../test/browser-wait.mjs';
import {mkdtemp,readFile,writeFile,rename,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import {execFileSync} from 'node:child_process';
import {integers,saveReport,summarize} from './benchmark-report.mjs';

const env=process.env;
const sizes=integers(env.BENCH_RECORDS||'0,100,1000',{max:50000});
const samples=integers(env.BENCH_SAMPLES||'5',{min:1,max:1000})[0];
const modes=(env.BENCH_CACHE||'cold,warm').split(',');
if(modes.some(m=>!['cold','warm'].includes(m)))throw Error('Expected cold or warm');
const timeout=integers(env.BENCH_TIMEOUT_MS||'30000',{min:1000,max:120000})[0];
const fields=['readyMs','saveReplyMs','savedMs','recordsMs','hiddenRows','hiddenCovers','rows','listCovers'];
const report={node:process.version,samples,plan:'guest',cases:[]};
const temp=await mkdtemp(join(tmpdir(),'orna-popup-'));
const extension=join(temp,'extension');
let pdf,context,base,control;
const server=createServer((_,response)=>{
  response.writeHead(200,{'Content-Type':'application/pdf','Cache-Control':'no-store'});
  response.end(pdf);
});

async function launch(profile,fresh){
  context=await chromium.launchPersistentContext(profile,{
    channel:'chromium',headless:true,executablePath:env.BENCH_CHROMIUM||undefined,
    viewport:{width:400,height:600},locale:'en-US',ignoreDefaultArgs:['--disable-extensions'],
    args:['--disable-extensions-except='+extension,'--load-extension='+extension,
      '--host-resolver-rules=MAP * ~NOTFOUND,EXCLUDE 127.0.0.1','--no-proxy-server']
  });
  base='chrome-extension://'+(await readFile('test/fixtures/upgrade/extension-id.txt','utf8')).trim()+'/src/';
  control=await context.newPage();
  await control.goto(base+'benchmark-control.html');
  report.browser=await control.evaluate(()=>navigator.userAgent);
  // The install handler opens the permission guide asynchronously. Wait for
  // the actual guide tab before clearing its flag in this disposable profile.
  if(fresh)await waitForAsync(control,async()=>{
    const tabs=await chrome.tabs.query({url:chrome.runtime.getURL('src/welcome.html')});
    return tabs.length>0;
  },null,{timeout});
  await control.evaluate(async()=>{
    if(!(await chrome.runtime.sendMessage({namespace:'orna-schema',type:'ready'}))?.ok)throw Error('Schema unavailable');
    await chrome.storage.local.set({uiLanguage:'en',uiTheme:'light'});
  });
  for(const p of context.pages())if(p!==control)await p.close();
  pdf??=await control.pdf();
}

async function seed(size,prepare=false){
  const backend=await control.evaluate(async ({n,prepare})=>{
    const {openApplicationLibrary}=await import('./application-library.mjs');
    const {createRecordStore}=await import('./record-store.mjs');
    const {COVER_RENDERER_VERSION}=await import('./cover-state.mjs');
    const lease=await openApplicationLibrary(chrome.storage.local);
    try{
      const books=Array.from({length:n},(_,i)=>({
        id:'bench-'+i,url:'https://example.invalid/doc-'+i+'.pdf',title:'Document '+i,
        type:'online',kind:'pdf',tracked:true,shelfId:'reading',lastOpenedAt:i+1,
        firstOpenedAt:i+1,readingStatus:'reading',readSeconds:60,progress:{page:5,pageCount:100}
      }));
      // Empty local thumbnail cache, no retry storm for synthetic URLs.
      const coverStatuses=Object.fromEntries(books.map(b=>[b.id,{state:'error',rendererVersion:COVER_RENDERER_VERSION}]));
      // Stage URLs before tracking them, so fixture setup cannot enqueue a
      // thumbnail generation job for every synthetic URL.
      const store=createRecordStore(lease);
      if(prepare)await store.replace(books.map(b=>({...b,tracked:false})));
      else{
        const {coverStatuses:previous}=await lease.get('coverStatuses');
        if(books.some(b=>previous?.[b.id]?.state!=='error'))throw Error('Fixture cover work escaped initialization');
      }
      await store.replace(books,{shelves:[{id:'reading',name:'Uncategorized'}],coverStatuses});
      if((await store.identities()).length!==n)throw Error('Seed membership mismatch');
      return Number.isSafeInteger(await lease.revision())?'indexeddb':'chrome.storage.local';
    }finally{lease.dispose();}
  },{n:size,prepare});
  if(report.backend&&report.backend!==backend)throw Error('Library backend changed between samples');
  report.backend=backend;
}

async function measure(url){
  const doc=await context.newPage();
  const popup=await context.newPage();
  const errors=[];
  popup.on('pageerror',e=>errors.push(e.message));
  try{
    await doc.goto(url);
    const [tab]=await control.evaluate(url=>chrome.tabs.query({url}),url);
    if(!tab)throw Error('Missing PDF tab');
    await popup.bringToFront();
    await popup.addInitScript(tabId=>{
      // A separate popup page would itself be the active tab. Redirect only
      // this lookup. The live background still resolves and saves the PDF.
      const query=chrome.tabs.query.bind(chrome.tabs);
      chrome.tabs.query=filters=>filters.active&&filters.currentWindow
        ?chrome.tabs.get(tabId).then(tab=>[tab]):query(filters);
      const send=chrome.runtime.sendMessage.bind(chrome.runtime);
      const row=window.bench={};
      window.coverCalls=0;
      chrome.runtime.sendMessage=(...args)=>{
        const response=send(...args);
        if(args[0]?.type==='enroll-current')response.then(r=>{
          if(!r?.ok||!r.added||r.book?.kind!=='pdf')throw Error('PDF not added');
          row.saveReplyMs=performance.now()-window.addStart;
          window.savedId=r.book.id;
        });
        return response;
      };
      const observer=new MutationObserver(()=>{
        const button=document.querySelector('#add-current');
        if(!button||document.body.inert)return;
        if(!row.readyMs&&!button.disabled&&document.querySelector('#current-title[title]')){
          row.readyMs=performance.now();
          row.hiddenRows=document.querySelectorAll('.compact-record').length;
          row.hiddenCovers=window.coverCalls;
        }
        if(!row.savedMs&&window.addStart&&button.classList.contains('is-saved')&&button.disabled){
          row.savedMs=performance.now()-window.addStart;
        }
        if(window.listStart){
          const first=document.querySelector('.compact-record');
          if(first?.dataset.recordId===window.savedId&&first.getClientRects().length){
            row.recordsMs=performance.now()-window.listStart;
            row.rows=document.querySelectorAll('.compact-record').length;
            row.listCovers=window.coverCalls-window.beforeList;
            observer.disconnect();
          }
        }
      });
      observer.observe(document,{childList:true,subtree:true,attributes:true,attributeFilter:['title','disabled','inert','hidden','class']});
    },tab.id);
    await control.evaluate(()=>chrome.storage.local.set({welcomeAuthorizationPending:false}));
    await popup.goto(base+'popup.html',{waitUntil:'domcontentloaded'});
    await popup.waitForFunction(()=>window.bench?.readyMs,null,{timeout});
    await popup.evaluate(()=>{
      window.addStart=performance.now();
      document.querySelector('#add-current').click();
    });
    await popup.waitForFunction(()=>window.bench.savedMs&&window.savedId,null,{timeout});
    await popup.evaluate(()=>{
      window.beforeList=window.coverCalls;
      window.listStart=performance.now();
      document.querySelector('[data-view="records"]').click();
    });
    await popup.waitForFunction(()=>window.bench.recordsMs,null,{timeout});
    if(errors.length)throw Error(errors.join('\n'));
    return await popup.evaluate(()=>window.bench);
  }finally{await popup.close();await doc.close();}
}

try{
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  execFileSync(process.execPath,['scripts/build-extension-payload.mjs',extension,'--upgrade-fixture']);
  const src=join(extension,'src');
  await writeFile(join(src,'benchmark-control.html'),'<!doctype html><title>Local PDF</title>Test PDF');
  // Count requests at the entry point, including asynchronous cache misses.
  await rename(join(src,'covers.mjs'),join(src,'benchmark-covers.mjs'));
  await writeFile(join(src,'covers.mjs'),`
    export * from './benchmark-covers.mjs';
    import {coverObjectUrl as original} from './benchmark-covers.mjs';
    export function coverObjectUrl(...args){
      if(globalThis.bench)globalThis.coverCalls++;
      return original(...args);
    }`);
  let sequence=0;
  for(const records of sizes)for(const cache of modes){
    const rows=[];
    const profile=join(temp,'profile-'+records+'-'+cache);
    // Cold starts reopen an existing seeded profile. A warm sample uses
    // the same browser after one discarded end-to-end run.
    await launch(profile,true);
    await seed(records,true);
    await context.close();
    context=null;
    for(let i=cache==='warm'?-1:0;i<samples;i++){
      if(!context)await launch(profile,false);
      await seed(records);
      const row=await measure('http://127.0.0.1:'+server.address().port+'/sample-'+ ++sequence +'.pdf');
      if(i>=0)rows.push(row);
      if(cache==='cold'||i===samples-1){await context.close();context=null;}
    }
    const summary=summarize(rows,fields);
    report.cases.push({records,cache,summary,rows});
    const results=Object.fromEntries(fields.map(k=>[k,['p50','p95'].map(q=>Math.round(summary.metrics[k][q]*10)/10)]));
    console.log(JSON.stringify({records,cache,samples,backend:report.backend,...results}));
    await rm(profile,{recursive:true,force:true});
  }
}finally{
  await context?.close();
  server.close();
  await rm(temp,{recursive:true,force:true});
  await saveReport(env.BENCH_OUTPUT||'artifacts/popup-benchmark.json',report);
}
