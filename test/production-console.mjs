// Production acceptance only. No user data, request bodies, cookies, raw URLs or traces in logs.
import {pathToFileURL} from 'node:url';
import {setTimeout as sleep} from 'node:timers/promises';
import {chromium} from 'playwright';

const origin='https://swordlab.dev',base='/api/products/orna/';
export const targets=[
  ['', ['sync-panel','cloud-usage-metrics'],['settings','billing/v1/cloud-usage']],
  ['reading',['translation-form'],['translation/config']],
  ['subscription',['billing-details'],['billing/v1/trial']],
  ['devices',['device-content'],['devices']],
  ['authorizations',['authorization-list'],['storage-auth/v1/connections']],
  ['data',['clear-action'],['data/v1/clear']]
].map(([name,ids,apis])=>({name:name||'cloud',path:'/console/orna/'+(name?name+'/':''),ids,apis}));
const opening=t=>'console/v1/open/'+t.name;
const known=new Set([...targets.map(opening),...targets.flatMap(x=>x.apis),'billing/v1/checkout','retain/v1/initialize']);
export function workerHeader(id){
  if(typeof id!=='string'||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id))throw Error('Invalid Worker version');
  return 'swordlab-website="'+id+'"';
}
function operation(url){
  if(url.origin!==origin)return;
  if(url.pathname==='/api/auth/get-session')return 'session';
  if(url.pathname.startsWith(base)){
    const key=url.pathname.slice(base.length);
    if(known.has(key))return key;
  }
}
// Navigation/Resource Timing already includes TLS in connect duration.
// A zero connection interval is common on a reused socket.
function network(r){
  if(!r?.requestStart||!r.responseStart)return null;
  const ms=n=>Math.max(0,Math.round(n*10)/10);
  const tls=r.secureConnectionStart>0?r.connectEnd-r.secureConnectionStart:0;
  return {dns:ms(r.domainLookupEnd-r.domainLookupStart),tcp:ms(r.connectEnd-r.connectStart-tls),
    tls:ms(tls),wait:ms(r.responseStart-r.requestStart),download:ms(r.responseEnd-r.responseStart)};
}
export function summarize(values){
  const sorted=[...values].sort((a,b)=>a-b),n=sorted.length;
  if(!n)throw Error('No samples');
  return {n,p50:(sorted[Math.floor((n-1)/2)]+sorted[Math.floor(n/2)])/2,p95:sorted[Math.ceil(n*.95)-1]};
}
export function metrics(nav,resources,since=0){
  const calls=[];
  let assets=0,cachedAssets=0;
  for(const r of resources){
    if(r.startTime<since)continue;
    const url=new URL(r.name),op=operation(url);
    if(op){
      const timing={};
      for(const {name,duration} of r.serverTiming??[]){
        if(['auth','d1','app','total','init','lookup','cold','snapshot'].includes(name)&&Number.isFinite(duration)&&duration>=0)timing[name]=duration;
      }
      const net=network(r);
      calls.push({op,...(net?{network:net}:{}),start:Math.round(r.startTime-since),end:Math.round(r.responseEnd-since),
        ...(Object.keys(timing).length?{timing}:{})});
    }
    if(url.origin===origin&&url.pathname.startsWith('/assets/')){
      assets++;
      if(!r.transferSize)cachedAssets++;
    }
  }
  return {network:network(nav),ttfb:nav?Math.round(nav.responseStart):null,dom:nav?Math.round(nav.domContentLoadedEventEnd):null,
    firstApi:calls.length?Math.min(...calls.map(c=>c.start)):null,
    lastApi:calls.length?Math.max(...calls.map(c=>c.end)):null,
    sessionCount:calls.filter(c=>c.op==='session').length,assets,cachedAssets,calls};
}
// Report only fixed public script names. Do not collect task attribution,
// dynamic paths, query strings, source code, or data outside the ready window.
const scripts=new Set(['site-copy.mjs','orna-console.mjs','orna-retain.js','orna-settings.js',
  'orna-translation-settings.js','orna-devices.js','orna-live-billing.js','orna-authorizations.js',
  'orna-authorization-state.mjs','orna-data-clear.mjs','orna-data-export.mjs']);
export function startup(resources,ready,tasks){
  const modules={};
  for(const r of resources){
    if(!(r.responseEnd>0&&r.responseEnd<=ready))continue;
    const url=new URL(r.name);
    if(url.origin!==origin||!url.pathname.startsWith('/assets/'))continue;
    const file=url.pathname.slice('/assets/'.length);
    if(scripts.has(file))modules[file]=Math.round(r.responseEnd);
  }
  if(!tasks)return {modules,longTasks:null,longTaskMs:null};
  let count=0,total=0;
  for(const {startTime,duration} of tasks){
    if(startTime>=ready)continue;
    count++;
    total+=Math.min(duration,ready-startTime);
  }
  return {modules,longTasks:count,longTaskMs:Math.round(total)};
}

// Leave headroom for concurrent reads and reset after inactivity.
export const pauseBefore=count=>count>=48?65000:0;
export function validateRead(target,data,contract){
  if(data.sessions.some(code=>code!==200))return 'session';
  if(contract==='none')return null;
  if(contract!=='single')throw Error('Unsupported contract');
  return data.sessions.length||data.calls.length!==1||data.calls[0].op!==opening(target)?'contract':null;
}
async function visit(page,target,sidebar,contract){
  const sessions=[],failed=[];
  const observe=res=>{
    const op=operation(new URL(res.url()));
    if(op&&!res.ok())failed.push(res.status());
    if(op==='session')sessions.push(res.status());
  };
  page.on('response',observe);
  try{
    const start=sidebar?await page.evaluate(path=>{
      const link=document.querySelector('a.settings-nav-item[href="'+path+'"]');
      const now={epoch:performance.timeOrigin,at:performance.now()};
      link.click();
      return now;
    },target.path):null;
    if(sidebar)await page.waitForURL(origin+target.path,{waitUntil:'commit'});
    else await page.goto(origin+target.path,{waitUntil:'commit'});
    const handle=await page.waitForFunction(({ids,path})=>{
      if(location.pathname!==path)return false;
      if(!ids.every(id=>{
        const el=document.getElementById(id);
        return el&&el.getClientRects().length&&!el.disabled&&!el.closest('[hidden],[inert]')&&getComputedStyle(el).visibility!=='hidden';
      }))return false;
      return {time:performance.now(),epoch:performance.timeOrigin};
    },target);
    const {time,epoch}=await handle.jsonValue();
    await handle.dispose();
    await page.waitForLoadState('domcontentloaded');
    // Validate identity separately so header latency cannot shift the content timestamp.
    await page.waitForSelector('[data-account-nav][data-session-state="signed-in"] .nav-profile-name');
    await page.waitForTimeout(250);
    const same=sidebar&&epoch===start.epoch;
    const {nav,resources,paint,tasks}=await page.evaluate(()=>({
      tasks:window.consoleTimingTasks??null,
      nav:performance.getEntriesByType('navigation')[0].toJSON(),
      resources:performance.getEntriesByType('resource').map(r=>({...r.toJSON(),serverTiming:r.serverTiming.map(({name,duration})=>({name,duration}))})),
      paint:performance.getEntriesByName('first-contentful-paint')[0]?.startTime
    }));
    const data=metrics(same?null:nav,resources,same?start.at:0);
    if(!same)data.startup={...startup(resources,time,tasks),interactive:Math.round(nav.domInteractive),
      documentEnd:Math.round(nav.responseEnd),encodedBytes:nav.encodedBodySize};
    const error=validateRead(target,{...data,sessions},contract);
    if(error||failed.length)return {...data,error:error||'http',sessions,failed};
    const offset=sidebar?epoch-start.epoch-start.at:0;
    return {...data,sessions,ready:Math.round(offset+time),clickToNavigation:same?null:Math.round(offset),
      newDocument:!same,fcp:!same&&paint?Math.round(paint):null};
  }catch{
    return {error:'navigation',sessions,failed};
  }finally{page.off('response',observe);}
}
async function run(){
  const {ORNA_TEST_EMAIL:email,ORNA_TEST_PASSWORD:password,BASELINE,CANDIDATE}=process.env;
  if(!email||!password||BASELINE===CANDIDATE)throw Error('Configuration');
  const rounds=Number(process.env.ROUNDS||5);
  const contract=process.env.READ_CONTRACT||'none';
  if(!Number.isInteger(rounds)||rounds<1||rounds>40||!['none','single'].includes(contract))throw Error('Inputs');
  const versions=[BASELINE,CANDIDATE].map(workerHeader);
  const browser=await chromium.launch(),login=await browser.newContext();
  const headers={Origin:origin};
  let signedIn=false;
  try{
    const auth=await login.request.post(origin+'/api/auth/sign-in/email',{headers,data:{email,password},maxRedirects:0});
    if(!auth.ok()){console.log('Login status',auth.status());throw Error('Sign-in');}
    signedIn=true;
    const storageState=await login.storageState();
    const open=async i=>{
      const context=await browser.newContext({storageState,viewport:{width:1440,height:900},locale:'zh-CN',
        extraHTTPHeaders:{'Cloudflare-Workers-Version-Overrides':versions[i]}});
      context.setDefaultTimeout(20000);
      await context.addInitScript(()=>{
        if(window!==window.top||!PerformanceObserver.supportedEntryTypes.includes('longtask'))return;
        const tasks=window.consoleTimingTasks=[];
        new PerformanceObserver(entries=>{
          for(const {startTime,duration} of entries.getEntries())tasks.push({startTime,duration});
        }).observe({type:'longtask',buffered:true});
      });
      return context.newPage();
    };
    console.log('Chromium',browser.version());
    const samples=[];
    let failures=0,sessionReads=0;
    async function timed(page,t,phase,i,round){
      const sidebar=phase!==0;
      const delay=pauseBefore(sessionReads);
      if(delay){await sleep(delay);sessionReads=0;}
      const result=await visit(page,t,sidebar,contract);
      sessionReads+=result.sessions.length;
      const sample={round,version:i,phase,sidebar,page:t.name,...result};
      samples.push(sample);
      console.log('SAMPLE '+JSON.stringify(sample));
      if(result.error){
        failures++;
        if(result.failed?.includes(429)||result.sessions?.includes(429)||failures>=3)throw Error('Invalid sample');
      }
    }
    // A fresh direct visit, the adjacent page via sidebar and an immediate revisit.
    for(let round=1;round<=rounds;round++){
      for(const [k,t] of targets.entries()){
        const pages=[await open(0),await open(1)];
        try{
          // Spend extra rounds on the cold path without multiplying refresh traffic.
          const sequence=round<=5?[t,targets[(k+1)%targets.length],t]:[t];
          for(const [phase,target] of sequence.entries()){
            for(const i of (round+k)%2?[0,1]:[1,0])await timed(pages[i],target,phase,i,round);
          }
        }finally{for(const page of pages)await page.context().close();}
      }
    }
    if(failures)throw Error('Incomplete run');
    for(const version of [0,1])for(const phase of [0,1,2])for(const page of ['all',...targets.map(t=>t.name)]){
      const rows=samples.filter(r=>r.version===version&&r.phase===phase&&(page==='all'||page===r.page));
      console.log('SUMMARY '+JSON.stringify({version,phase,page,...summarize(rows.map(r=>r.ready))}));
    }
  }finally{
    try{
      if(signedIn){
        const logout=await login.request.post(origin+'/api/auth/sign-out',{headers,data:{},maxRedirects:0});
        if(!logout.ok())throw Error('Logout');
        console.log('Signed out');
      }
    }finally{await browser.close();}
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  run().catch(()=>{console.error('Console acceptance failed');process.exitCode=1;});
}
