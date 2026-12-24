import {chromium} from 'playwright';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {integers,metadata,saveReport,installPaintObserver,pageMetrics,ready,summarize} from './benchmark-report.mjs';

// A disposable, local-only guest profile. No real credentials or production API.
const env=process.env,samples=integers(env.BENCH_SAMPLES||'30',{min:1,max:1000})[0];
const counts=integers(env.BENCH_RECORDS||'0,100,1000,5000,10000,50000',{max:50000});
const timeout=integers(env.BENCH_TIMEOUT_MS||'15000',{min:1000,max:120000})[0];
const modes=(env.BENCH_CACHE||'warm,cold').split(',');
const cases=['library-list','library-grid','popup','popup-records','add','settings-general','settings-appearance','settings-permissions','settings-cloud','settings-about','account','welcome','privacy','licenses','changelog'];
const selected=env.BENCH_PAGES?.split(',')||cases;
if(modes.some(x=>!['cold','warm'].includes(x))||selected.some(x=>!cases.includes(x)))throw Error('Unknown benchmark scenario');
const dir=await mkdtemp(join(tmpdir(),'orna-page-bench-')),extension=join(dir,'extension');
let context,page,base;
const fields=['readyMs','switchMs','fcpMs','lcpMs','domMs','loadMs','ttfbMs','resourceCount','transferBytes','heapBytes','storageBytes'];
const report={schemaVersion:1,cases:[]};
async function launch(profile){
  context=await chromium.launchPersistentContext(profile,{headless:true,channel:env.BENCH_CHANNEL||'chromium',
    ...(env.BENCH_CHROMIUM?{executablePath:env.BENCH_CHROMIUM}:{}),locale:'en-US',ignoreDefaultArgs:['--disable-extensions'],
    args:['--no-sandbox','--disable-extensions-except='+extension,'--load-extension='+extension,'--host-resolver-rules=MAP * ~NOTFOUND','--no-proxy-server']});
  await installPaintObserver(context);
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
  await page.evaluate(async n=>{
    await chrome.storage.local.set({welcomeIntroduced:true,welcomeAuthorizationPending:false,uiLanguage:'en',uiTheme:'light'});
    const {openApplicationLibrary}=await import('./application-library.mjs');
    const {createRecordStore}=await import('./record-store.mjs');
    const books=Array.from({length:n},(_,i)=>({id:'bench-'+i,url:'https://example.invalid/doc-'+i+(i%3===0?'.pdf':''),kind:i%3===0?'pdf':'web',type:'online',tracked:true,title:'Benchmark document '+i,shelfId:'reading',lastOpenedAt:i+1,firstOpenedAt:i+1,openCount:1,readSeconds:60,...(i%3===0?{progress:{page:5,pageCount:100}}:{})}));
    const lease=await openApplicationLibrary(chrome.storage.local);
    try{
      const store=createRecordStore(lease);
      await store.replace(books,{shelves:[{id:'reading',name:'Uncategorized'}]});
      if((await store.identities()).length!==n)throw Error('Seed membership mismatch');
    }finally{lease.dispose();}
  },n);
  return page.evaluate(()=>chrome.storage.local.getBytesInUse(null));
}
async function measure(name,n,storageBytes){
  const errors=[];const onError=()=>errors.push('pageerror');
  page.on('pageerror',onError);let row={storageBytes};
  try{
    const library=name.startsWith('library-')||name==='add'||name.startsWith('settings-');
    const popup=name.startsWith('popup');
    const file=library?'library':popup?'popup':name;
    if(library){
      await page.goto(base+'benchmark-control.html');
      await page.evaluate(value=>localStorage.setItem('orna.recordView',value),name==='library-grid'?'grid':'list');
    }
    await page.goto(base+file+'.html',{waitUntil:'commit',timeout});
    const selector=library?(n?(name==='library-grid'?'#records .record-card':'#records .record-row'):'#records > *'):
      popup?'#current-title[title]':name==='account'?'#account-login':name==='welcome'?'h1':'h1';
    row.readyMs=await ready(page,selector,timeout);
    if(name==='popup-records'||name==='add'||name.startsWith('settings-')){
      const target=name==='popup-records'?'[data-view="records"]':name==='add'?'[data-view="add"]':'#open-settings';
      const start=await page.evaluate(()=>performance.now());
      await page.locator(target).click({timeout});
      if(name.startsWith('settings-')&&name!=='settings-general')await page.locator('[data-settings-section="'+name.slice(9)+'"]').click({timeout});
      const visible=name==='popup-records'?'#recent-records > *':name==='add'?'#view-add':'#settings-'+name.slice(9);
      await ready(page,visible,timeout);
      row.switchMs=Math.round(await page.evaluate(start=>performance.now()-start,start));
    }
    await page.waitForLoadState('load',{timeout});await page.waitForTimeout(100);
    Object.assign(row,await pageMetrics(page));
    if(errors.length)throw Error('pageerror');
  }catch(e){row.error=e.name==='TimeoutError'?'timeout':String(e.message).slice(0,160);try{Object.assign(row,await pageMetrics(page));}catch{}}
  finally{page.off('pageerror',onError);}
  return {...row,errors};
}
try{
  execFileSync(process.execPath,['scripts/build-extension-payload.mjs',extension,'--upgrade-fixture'],{stdio:'inherit'});
  await writeFile(join(extension,'src/benchmark-control.html'),'<!doctype html><title>Benchmark control</title>');
  report.metadata=metadata(null,{samples,timeout,mode:'packaged MV3; local guest; external DNS blocked',region:env.BENCH_REGION||'unspecified',storageBytes:'chrome.storage.local only, excludes IndexedDB',cache:'warm repeated same profile/worker after prime; cold browser restart with same seeded profile; schema setup excluded',lcp:'last observed candidate at capture'});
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
      const scenario={plan:'guest',records:n,page:name,cache};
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
      console.log(JSON.stringify({...scenario,attempts:summary.attempts,failures:summary.failures,ready:summary.metrics.readyMs,switch:summary.metrics.switchMs}));
    }
    await close().catch(()=>{});await rm(profile,{recursive:true,force:true});
  }
}finally{
  await close().catch(()=>{});await rm(dir,{recursive:true,force:true});
  await saveReport(env.BENCH_OUTPUT||'artifacts/page-benchmark.json',report);
}
if(report.cases.some(c=>c.summary.failures))process.exitCode=1;
