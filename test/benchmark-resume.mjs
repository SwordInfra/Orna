import {startDomainController} from './worker-controller-fixture.mjs';
import {BOOK_INDEX,bookKey,identity} from '../src/record-store.mjs';
// Controlled unit-level benchmark: real background/Cloud Sync modules,
// synthetic storage, tabs and API responses. No browser or production IO.
import assert from 'node:assert/strict';
import {CLOUD_KEY} from '../src/cloud-progress.mjs';
import {libraryKey} from '../src/cloud-library.mjs';
import {ACCOUNT_KEY} from '../src/account-client.mjs';
import {readFile} from 'node:fs/promises';
import {performance} from 'node:perf_hooks';
import {cpus,platform,arch} from 'node:os';
const sleep=ms=>ms?new Promise(r=>setTimeout(r,ms)):Promise.resolve();
const event=()=>{const listeners=[];return {addListener:f=>listeners.push(f),emit:(...args)=>listeners.forEach(f=>f(...args))};};
const percentile=(values,p)=>[...values].sort((a,b)=>a-b)[Math.ceil(values.length*p)-1];
const round=v=>Math.round(v*10)/10;
const summarize=values=>({p50:round(percentile(values,.5)),p95:round(percentile(values,.95))});
const token='a'.repeat(43),user='benchmark';
const fixture=await readFile(new URL('./fixtures/edge-progress.sqlite',import.meta.url));
const localUrl='file:///home/dj/wl-edge-probe.FneK6K/progress-test.pdf';
const profile='file:///tmp/Profile/';
const manifest=JSON.parse(await readFile(new URL('../manifest.json',import.meta.url),'utf8'));
const report={version:manifest.version,scope:'Node unit harness; structuredClone storage, synthetic browser/network; no PDF render; milliseconds',samples:30,environment:{node:process.version,platform:platform(),arch:arch(),cpus:cpus().length,cpu:cpus()[0]?.model},scenarios:[]};
const originalDebug=console.debug;
console.debug=()=>{};
async function run({name,count=1,loggedIn=true,local=false,cloud=false,delay=0,cold=false,signMiss=false,edge=false}){
 const books=Array.from({length:count},(_,i)=>({id:'b'+i,title:'PDF '+i,tracked:true,kind:'pdf',type:'online',url:'https://example.test/'+i+'.pdf',progress:{version:2,page:8,updatedAt:1},pdfMetadata:{url:'https://example.test/'+i+'.pdf',pageCount:12},readingStatus:'reading',shelfId:'reading'}));
 if(local)Object.assign(books[0],{type:'local',url:localUrl,pdfMetadata:{url:localUrl,pageCount:12}});
 const target=books[0],lk=await libraryKey(user,{kind:'record',source:'online_pdf',url:target.url});
 const signDate=new Date().toISOString().replace(/[-:]/g,'').replace(/\.\d{3}Z/,'Z');
 const signed='https://'+'a'.repeat(32)+'.r2.cloudflarestorage.com/orna-storage/'+user+'/'+lk+'/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/a.pdf?X-Amz-Signature='+'b'.repeat(64)+'&X-Amz-Date='+signDate+'&X-Amz-Expires=7200';
 const data={[BOOK_INDEX]:books.map(identity),...Object.fromEntries(books.map(b=>[bookKey(b.id),b])),shelves:[{id:'reading',name:'未分类'}],coverStatuses:Object.fromEntries(books.map(b=>[b.id,{state:'ready'}])),nativeProgressDb:profile+'Pdf/pdfSQLite'};
 if(loggedIn)data[ACCOUNT_KEY]={token,user:{id:user},expiresAt:Date.now()+3600000};
 const session={nativeProgressDiscovery:{db:profile+'Pdf/pdfSQLite'}};
 let metrics=null,opened;
 const measure=(label,start)=>{if(metrics){metrics[label]=(metrics[label]||0)+performance.now()-start;metrics[label+'Count']=(metrics[label+'Count']||0)+1;}};
 const get=store=>async keys=>{const start=performance.now();const names=keys===null?Object.keys(store):Array.isArray(keys)?keys:[keys];const result=Object.fromEntries(names.filter(k=>Object.hasOwn(store,k)).map(k=>[k,structuredClone(store[k])]));if(metrics)metrics.recordReads=(metrics.recordReads||0)+names.filter(k=>k.startsWith('book:')).length;measure('storageRead',start);return result;};
 const set=store=>async patch=>{const start=performance.now();Object.assign(store,structuredClone(patch));if(metrics)metrics.recordWrites=(metrics.recordWrites||0)+Object.keys(patch).filter(k=>k.startsWith('book:')).length;measure('storageWrite',start);};
 Object.defineProperty(globalThis,'navigator',{configurable:true,value:{userAgent:edge?'Edg/158.0':'Chrome/158.0'}});
 globalThis.chrome={mimeHandler:{getMimeHandlerOptions:async()=>({enabled:true})},storage:{local:{get:get(data),set:set(data)},session:{get:get(session),set:set(session)}},permissions:{onAdded:event(),contains:async()=>false},extension:{isAllowedFileSchemeAccess:async()=>edge},alarms:{create:async()=>{},onAlarm:event()},runtime:{id:'benchmark',getURL:path=>'chrome-extension://benchmark/'+path,onMessage:event(),onInstalled:event(),onStartup:event(),getPlatformInfo:async()=>({os:'linux'})},tabs:{onUpdated:event(),onActivated:event(),onRemoved:event(),query:async()=>{if(metrics)metrics.tabQueryCount=(metrics.tabQueryCount||0)+1;return [];},create:async({url})=>{opened=url;}}};
 globalThis.fetch=async(url,opts)=>{
   if(url===profile+'Pdf/pdfSQLite'){if(metrics)metrics.nativeReads=(metrics.nativeReads||0)+1;return new Response(fixture);}
   let label,response;
   if(url.endsWith('/settings')){label='settings';response={user_id:user,sync_mode:'orna_cloud',updated_at:1,store_online_pdfs:cloud,online_pdf_preference:cloud?'cloud':'source'};}
   else if(url.endsWith('/pull')){label='pull';response={records:JSON.parse(opts.body).keys.map(key=>({key,page:8,revision:1}))};}
   else if(url.endsWith('/open-direct')){label='sign';response={url:signed};}
   else if(url.endsWith('/library/list'))return Response.json({error:'library_consent_required'},{status:403});
   else throw Error('Unexpected benchmark request');
   const t=performance.now();await sleep(delay);measure(label,t);return Response.json(response);
 };
 startDomainController();
 const call=type=>new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'weblibrary',type,bookId:target.id},{},resolve));
 // Prime the account-scoped settings cache independently of opening.
 if(loggedIn)assert.equal((await new Promise(resolve=>chrome.runtime.onMessage.emit({namespace:'orna-cloud',type:'status'},{id:'benchmark',url:'chrome-extension://benchmark/src/library.html'},resolve))).state,'enabled');
 // Prime account settings and exercise the initial Reader handoff.
 assert.equal((await call('open-record')).ok,true);
 const rows=[];
 for(let i=0;i<35;i++){
   if(cold&&data[CLOUD_KEY])data[CLOUD_KEY].settingsCheckedAt=0;
   // Title changes do not affect the requirement for fresh signing.
   if(signMiss)data[bookKey(target.id)].title="Renamed "+i;
   if(edge&&cold)chrome.tabs.onUpdated.emit(1,{url:'about:blank'},{id:1,url:'about:blank'});
   metrics={};const start=performance.now();const result=await call('open-record');metrics.wall=performance.now()-start;
   assert.equal(result.ok,true,result.error);
   assert.equal(data[bookKey(target.id)].progress.page,8);
   if(!cloud)assert.equal(opened,target.url);
   assert.equal(metrics.settingsCount||0,0,'foreground never refreshes settings');
   assert.equal(metrics.pullCount||0,loggedIn&&!local?1:0);
   assert.equal(metrics.nativeReads||0,0);
   if(cloud){assert.equal(new URL(opened).searchParams.get('record'),target.id);assert.ok(!opened.includes('X-Amz-'));assert.equal(metrics.signCount||0,1,'every new cloud viewer obtains a fresh signature');}
   assert.ok((metrics.recordReads||0)<=5,'single resume must not load the catalog records');
   if(i>=5)rows.push({...metrics,...result.timings});
   metrics=null;
 }
 const fields=['wall','queueMs','nativeMs','progressMs','signingMs','storageRead','storageWrite','settings','pull','sign','storageReadCount','storageWriteCount','recordReads','recordWrites','tabQueryCount','nativeReads','settingsCount','pullCount','signCount'];
 const summary=Object.fromEntries(fields.map(k=>[k,summarize(rows.map(r=>r[k]||0))]));
 report.scenarios.push({name,count,delay,summary,samples:rows});
}
try{
 for(const spec of [
  {name:'anonymous-source',loggedIn:false},
  {name:'local-settled',loggedIn:false,local:true,edge:true},
  {name:'local-invalidated',loggedIn:false,local:true,edge:true,cold:true},
  ...[1,100,1000,5000].map(count=>({name:'source-warm-'+count,count})),
  {name:'source-warm-100ms',delay:100},
  {name:'source-stale-settings-100ms',delay:100,cold:true},
  {name:'cloud-cached-settings-100ms',delay:100,cloud:true},
  {name:'cloud-stale-settings-100ms',delay:100,cloud:true,cold:true},
  {name:'cloud-cached-settings-renamed-100ms',delay:100,cloud:true,signMiss:true},
  {name:'cloud-stale-settings-renamed-100ms',delay:100,cloud:true,cold:true,signMiss:true}
 ])await run(spec);
}finally{console.debug=originalDebug;}
console.log(JSON.stringify(report,null,2));
