import {chromium} from 'playwright';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {integers,metadata,saveReport,installPaintObserver,pageMetrics,ready,summarize} from './benchmark-report.mjs';

// A disposable, local-only profile. No real credentials or production API.
const env=process.env,samples=integers(env.BENCH_SAMPLES||'30',{min:1,max:1000})[0];
const counts=integers(env.BENCH_RECORDS||'0,100,1000,5000,10000,50000',{max:50000});
const timeout=integers(env.BENCH_TIMEOUT_MS||'15000',{min:1000,max:120000})[0];
const trace=env.BENCH_TRACE==='1';
const account=env.BENCH_ACCOUNT==='1',missing=env.BENCH_MISSING_COVERS==='1';
const modes=(env.BENCH_CACHE||'warm,cold').split(',');
const cases=['library-list','library-grid','popup','popup-records','settings-general','settings-appearance','settings-permissions','settings-cloud','settings-about','account','welcome','privacy','licenses','changelog'];
if(account)cases.push('activity');
const selected=env.BENCH_PAGES?.split(',')||cases;
if(modes.some(x=>!['cold','warm'].includes(x))||selected.some(x=>!cases.includes(x)))throw Error('Unknown benchmark scenario');
const dir=await mkdtemp(join(tmpdir(),'orna-page-bench-')),extension=join(dir,'extension');
let context,page,base;
const fields=['readyMs','pageMs','filterMs','updateMs','searchMs','broadMs','switchMs','fcpMs','lcpMs','domMs','loadMs','ttfbMs','resourceCount','transferBytes','heapBytes','storageBytes'];
const report={schemaVersion:1,cases:[]};
if(trace)fields.push('readBytes','writeBytes','recordReads','recordWrites','ipcCalls','requests','peakHeapBytes','resumeMs');

// Opt-in only. Counting structured results as UTF-8 JSON perturbs timings.
// Do not retain titles, URLs, credentials or other request/response content.
function instrumentPage(){
  if(!location.pathname.endsWith('/library.html'))return;
  const stats=window.__benchStats={readBytes:0,writeBytes:0,recordReads:0,recordWrites:0,ipcCalls:0,requests:0};
  const encoder=new TextEncoder();
  function count(value,write=false){
    if(value==null)return;
    stats[write?'writeBytes':'readBytes']+=encoder.encode(JSON.stringify(value)).length;
    if(!Array.isArray(value))value=[value];
    for(const row of value)if(row?.book)stats[write?'recordWrites':'recordReads']++;
  }
  for(const proto of [IDBIndex.prototype,IDBObjectStore.prototype]){
    for(const method of ['get','getAll','openCursor','add','put']){
      const original=proto[method];
      if(!original)continue;
      proto[method]=function(...args){
        const request=original.apply(this,args);
        if(method==='add'||method==='put')count(args[0],true);
        else request.addEventListener('success',()=>count(method==='openCursor'?request.result?.value:request.result));
        return request;
      };
    }
  }
  const send=chrome.runtime.sendMessage.bind(chrome.runtime);
  chrome.runtime.sendMessage=(...args)=>{stats.ipcCalls++;return send(...args);};
  const sample=()=>{
    stats.peakHeapBytes=Math.max(stats.peakHeapBytes||0,performance.memory?.usedJSHeapSize||0);
    requestAnimationFrame(sample);
  };
  sample();
}

async function resume(){
  const pages=new Set(context.pages());
  try{
    return await page.evaluate(async()=>{
      const {openApplicationLibrary}=await import('./application-library.mjs');
      const lease=await openApplicationLibrary(chrome.storage.local);
      try{
        const start=performance.now();
        const result=await chrome.runtime.sendMessage({namespace:'weblibrary',type:'open-record',bookId:'bench-0',accessId:lease.accessId});
        if(!result?.opened)throw Error('Resume failed');
        return Math.round(performance.now()-start);
      }finally{lease.dispose();}
    });
  }finally{
    for(const tab of context.pages())if(!pages.has(tab))await tab.close();
    await page.bringToFront();
  }
}
async function launch(profile){
  context=await chromium.launchPersistentContext(profile,{headless:true,channel:env.BENCH_CHANNEL||'chromium',
    ...(env.BENCH_CHROMIUM?{executablePath:env.BENCH_CHROMIUM}:{}),locale:'en-US',ignoreDefaultArgs:['--disable-extensions'],
    args:[...(trace?['--enable-precise-memory-info']:[]),'--no-sandbox','--disable-extensions-except='+extension,'--load-extension='+extension,'--host-resolver-rules=MAP * ~NOTFOUND','--no-proxy-server']});
  await installPaintObserver(context);
  if(trace)await context.addInitScript(instrumentPage);
  const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout});
  base='chrome-extension://'+new URL(worker.url()).host+'/src/';
  page=await context.newPage();
  await page.goto(base+'benchmark-control.html');
  const response=await page.evaluate(()=>chrome.runtime.sendMessage({namespace:'orna-schema',type:'ready'}));
  if(!response?.ok)throw Error('schema_unavailable');
  for(const other of context.pages())if(other!==page)await other.close();
}
async function close(){const current=context;context=null;page=null;await current?.close();}
async function seed(n){
  await page.evaluate(async ({n,account,missing})=>{
    if(account){
      const user={id:'bench',name:'Benchmark',email:'bench@example.invalid'};
      await chrome.storage.local.set({swordlabAccountCredential:{user,scope:'device:bench',deviceId:'bench',
        token:'b'.repeat(43),refreshToken:'r'.repeat(43),expiresAt:Date.now()+3600000}});
      if(!(await chrome.runtime.sendMessage({namespace:'orna-schema',type:'ready'}))?.ok)throw Error('account_unavailable');
    }
    await chrome.storage.local.set({onboardingPending:false,welcomeIntroduced:true,welcomeAuthorizationPending:false,uiLanguage:'en',uiTheme:'light'});
    const {openApplicationLibrary}=await import('./application-library.mjs');
    const {createRecordStore}=await import('./record-store.mjs');
    const books=Array.from({length:n},(_,i)=>({id:'bench-'+i,url:'https://example.invalid/doc-'+i+(i%3===0?'.pdf':''),kind:i%3===0?'pdf':'web',type:'online',tracked:true,title:'Benchmark document '+i,shelfId:'reading',lastOpenedAt:i+1,firstOpenedAt:i+1,openCount:1,readSeconds:60,readingStatus:i%4===0?'finished':'reading',...(i%3===0?{progress:{page:5,pageCount:100}}:{})}));
    const lease=await openApplicationLibrary(chrome.storage.local);
    try{
      const store=createRecordStore(lease);
      const {COVER_RENDERER_VERSION}=await import('./cover-state.mjs');
      // A settled offline library: no thumbnail network or permission retries.
      const coverStatuses=missing?{}:Object.fromEntries(books.map(book=>[book.id,book.kind==='web'
        ?{state:'web-fallback'}:{state:'error',rendererVersion:COVER_RENDERER_VERSION}]));
      await store.replace(books,{coverStatuses,shelves:[{id:'reading',name:'Uncategorized'}]});
      if((await store.identities()).length!==n)throw Error('Seed membership mismatch');
    }finally{lease.dispose();}
  },{n,account,missing});
  return page.evaluate(()=>chrome.storage.local.getBytesInUse(null));
}
// Wait for the expected rows, not just a click or a change in the picker.
async function interact(n){
  const measure=async(selector,expected,term)=>{
    const start=await page.evaluate(({selector,term})=>{
      const node=document.querySelector(selector),t=performance.now();
      if(selector==='#search'){
        node.value=term;node.dispatchEvent(new Event('input',{bubbles:true}));
      }else node.click();
      return t;
    },{selector,term});
    return Math.round((await ready(page,expected,timeout))-start);
  };
  const pageMs=await measure('[data-page-action=next]','#records [data-record-id="bench-'+(n-11)+'"]');
  const id='bench-'+(Math.floor((n-1)/4)*4);
  const filterMs=await measure('[data-reading-view=finished]','#records [data-record-id="'+id+'"]');
  const updateMs=await page.evaluate(async ({id,timeout})=>{
    const {openApplicationLibrary}=await import('./application-library.mjs');
    const {createRecordStore}=await import('./record-store.mjs');
    const lease=await openApplicationLibrary(chrome.storage.local);
    try{
      const store=createRecordStore(lease),book=await store.get(id);
      const title=book.title.endsWith('!')?book.title.slice(0,-1):book.title+'!';
      const start=performance.now();
      await store.update({...book,title},book);
      while(document.querySelector('[data-record-id="'+id+'"] .record-title')?.textContent!==title){
        if(performance.now()-start>timeout)throw Error('update timeout');
        await new Promise(resolve=>requestAnimationFrame(resolve));
      }
      return Math.round(performance.now()-start);
    }finally{lease.dispose();}
  },{id,timeout});
  const searchMs=await measure('#search','#records [data-record-id="bench-0"]:only-child','doc-0.pdf');
  // Replace the narrow term with a broad one. The top finished book was
  // absent from the preceding result, so this cannot match the stale page.
  const broadMs=await measure('#search','#records [data-record-id="'+id+'"]','example.invalid');
  return {pageMs,filterMs,updateMs,searchMs,broadMs};
}
async function measure(name,n,storageBytes){
  const errors=[];const onError=()=>errors.push('pageerror');
  page.on('pageerror',onError);let row={storageBytes};
  try{
    const library=name.startsWith('library-')||name==='activity'||name.startsWith('settings-');
    const popup=name.startsWith('popup');
    const file=library?'library':popup?'popup':name;
    if(library){
      await page.goto(base+'benchmark-control.html');
      await page.evaluate(value=>localStorage.setItem('orna.recordView',value),name==='library-grid'?'grid':'list');
    }
    await page.goto(base+file+'.html'+(library&&name!=='activity'?'#records':''),{waitUntil:'commit',timeout});
    const selector=name==='activity'?(n?'#activity-recent [data-book]':'#activity-recent > *'):library?(n?(name==='library-grid'?'#records .record-card':'#records .record-row'):'#records > *'):
      popup?'#current-title[title]':name==='account'?'#account-login':name==='welcome'?'h1':'h1';
    row.readyMs=await ready(page,selector,timeout);
    if(trace&&library)row.initial=await page.evaluate(()=>({...window.__benchStats}));
    if(name==='library-list'&&n>=20)Object.assign(row,await interact(n));
    if(name==='popup-records'||name.startsWith('settings-')){
      const target=name==='popup-records'?'[data-view="records"]':'#open-settings';
      const start=await page.evaluate(()=>performance.now());
      await page.locator(target).click({timeout});
      if(name.startsWith('settings-')&&name!=='settings-general')await page.locator('[data-settings-section="'+name.slice(9)+'"]').click({timeout});
      const visible=name==='popup-records'?'#recent-records > *':'#settings-'+name.slice(9);
      await ready(page,visible,timeout);
      row.switchMs=Math.round(await page.evaluate(start=>performance.now()-start,start));
    }
    await page.waitForLoadState('load',{timeout});await page.waitForTimeout(100);
    Object.assign(row,await pageMetrics(page));
    if(trace&&library){
      Object.assign(row,await page.evaluate(()=>window.__benchStats));
      row.requests=row.waterfall.filter(r=>r.initiator==='fetch'||r.initiator==='xmlhttprequest').length;
      if(name==='library-list'&&n)row.resumeMs=await resume();
    }
    if(errors.length)throw Error('pageerror');
  }catch(e){row.error=e.name==='TimeoutError'?'timeout':String(e.message).slice(0,160);try{Object.assign(row,await pageMetrics(page));}catch{}}
  finally{page.off('pageerror',onError);}
  return {...row,errors};
}
try{
  execFileSync(process.execPath,['scripts/build-extension-payload.mjs',extension,'--upgrade-fixture'],{stdio:'inherit'});
  await writeFile(join(extension,'src/benchmark-control.html'),'<!doctype html><title>Benchmark control</title>');
  report.metadata=metadata(null,{samples,trace,timeout,mode:'packaged MV3; local synthetic library; external DNS blocked',region:env.BENCH_REGION||'unspecified',storageBytes:'chrome.storage.local only, excludes IndexedDB',cache:'warm repeated same profile/worker after prime; cold browser restart with same seeded profile; schema setup excluded',lcp:'last observed candidate at capture'});
  for(const n of counts){
    const profile=join(dir,'profile-'+n);
    let storageBytes,seedError;
    try{
      await launch(profile);report.metadata.browser=await page.evaluate(()=>navigator.userAgent);
      report.metadata.extensionVersion=await page.evaluate(()=>chrome.runtime.getManifest().version);
      storageBytes=await seed(n);
    }catch(e){seedError=String(e.message).slice(0,180);}
    for(const name of selected)for(const cache of modes){
      if(['welcome','privacy','licenses','changelog'].includes(name)&&n!==counts[0])continue;
      const scenario={missingCovers:missing,plan:account?'offline-fixture':'guest',records:n,page:name,cache};
      const rows=[];
      if(seedError){rows.push({error:'seed_failed: '+seedError});}
      else{
        if(cache==='warm'){
          await close().catch(()=>{});
          try{await launch(profile);const primed=await measure(name,n,storageBytes);if(primed.error)await close().catch(()=>{});}catch{await close().catch(()=>{});}
        }
        for(let i=0;i<samples;i++){
          try{
            if(cache==='cold'){await close();await launch(profile);}
            else if(!context){await launch(profile);await measure(name,n,storageBytes);}
            const row=await measure(name,n,storageBytes);rows.push(row);
            if(row.error)await close().catch(()=>{});
          }catch(e){rows.push({error:String(e.message).slice(0,160)});await close().catch(()=>{});}
          finally{if(cache==='cold')await close().catch(()=>{});}
        }
      }
      const summary=summarize(rows,fields);report.cases.push({...scenario,summary,samples:rows});
      console.log(JSON.stringify({...scenario,attempts:summary.attempts,failures:summary.failures,ready:summary.metrics.readyMs,switch:summary.metrics.switchMs,pageTime:summary.metrics.pageMs}));
    }
    await close().catch(()=>{});await rm(profile,{recursive:true,force:true});
  }
}finally{
  await close().catch(()=>{});await rm(dir,{recursive:true,force:true});
  await saveReport(env.BENCH_OUTPUT||'artifacts/page-benchmark.json',report);
}
if(report.cases.some(c=>c.summary.failures))process.exitCode=1;
