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
const known=new Set([...targets.flatMap(x=>x.apis),'billing/v1/checkout','retain/v1/initialize']);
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
export function metrics(nav,resources){
  const calls=[];
  let assets=0,cachedAssets=0;
  for(const r of resources){
    const url=new URL(r.name),op=operation(url);
    if(op)calls.push({op,start:Math.round(r.startTime),end:Math.round(r.responseEnd)});
    if(url.origin===origin&&url.pathname.startsWith('/assets/')){
      assets++;
      if(!r.transferSize)cachedAssets++;
    }
  }
  return {ttfb:Math.round(nav.responseStart),dom:Math.round(nav.domContentLoadedEventEnd),
    firstApi:calls.length?Math.min(...calls.map(c=>c.start)):null,
    lastApi:calls.length?Math.max(...calls.map(c=>c.end)):null,
    sessionCount:calls.filter(c=>c.op==='session').length,assets,cachedAssets,calls};
}
// Better Auth resets this endpoint's counter after 60 seconds of inactivity.
// Each 36-visit block contains at most 48 expected session reads, including
// duplicate requests from the baseline subscription and data pages.
export function pauseBefore(index){
  return index>0&&index%36===0?65000:0;
}
async function visit(page,target,sidebar,after){
  const statuses=new Map(),sessions=[];
  const observe=res=>{
    const op=operation(new URL(res.url()));
    if(op)statuses.set(op,res.status());
    if(op==='session')sessions.push(res.status());
  };
  page.on('response',observe);
  try{
    const start=sidebar?await page.evaluate(path=>{
      const link=document.querySelector('a.settings-nav-item[href="'+path+'"]');
      const now=performance.timeOrigin+performance.now();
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
    await page.waitForTimeout(250);
    if(!sessions.length)await page.waitForResponse(res=>operation(new URL(res.url()))==='session',{timeout:5000});
    if(sessions.some(code=>code!==200))return {error:'session',sessions};
    const {nav,resources,preload,paint}=await page.evaluate(()=>({
      nav:performance.getEntriesByType('navigation')[0].toJSON(),
      resources:performance.getEntriesByType('resource').map(r=>r.toJSON()),
      preload:!!document.querySelector('link[rel="modulepreload"][href="/assets/site-copy.mjs"]'),
      paint:performance.getEntriesByName('first-contentful-paint')[0]?.startTime
    }));
    if(preload!==after)return {error:'version'};
    const data=metrics(nav,resources);
    if(!target.apis.every(op=>statuses.get(op)===200))return {error:'target',status:target.apis.map(op=>statuses.get(op)||0)};
    const offset=sidebar?epoch-start:0;
    return {...data,sessions,ready:Math.round(offset+time),clickToNavigation:Math.round(offset),
      newDocument:!sidebar||epoch>=start-1,fcp:paint?Math.round(paint):null};
  }catch{
    return {error:'navigation',sessions,status:target.apis.map(op=>statuses.get(op)||0)};
  }finally{page.off('response',observe);}
}
async function run(){
  const {ORNA_TEST_EMAIL:email,ORNA_TEST_PASSWORD:password,BASELINE,CANDIDATE}=process.env;
  if(!email||!password||BASELINE===CANDIDATE)throw Error('Configuration');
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
      return context.newPage();
    };
    console.log('Chromium',browser.version());
    const warm=[await open(0),await open(1)];
    let next=0,failures=0,visits=0;
    async function timed(page,t,sidebar,i,round){
      await sleep(Math.max(pauseBefore(visits++),next-Date.now()));
      next=Date.now()+1750;
      const result=await visit(page,t,sidebar,i===1);
      console.log('SAMPLE '+JSON.stringify({round,version:i,sidebar,page:t.name,...result}));
      if(result.error){
        failures++;
        if(!round||result.error==='version'||result.sessions?.includes(429)||failures>=3)throw Error('Invalid sample');
      }
    }
    for(const i of [0,1])await timed(warm[i],targets.at(-1),false,i,0);
    for(let round=1;round<=5;round++){
      for(const sidebar of [false,true]){
        for(const [k,t] of targets.entries()){
          for(const i of (round+k)%2?[0,1]:[1,0]){
            const page=sidebar?warm[i]:await open(i);
            try{await timed(page,t,sidebar,i,round);}
            finally{if(!sidebar)await page.context().close();}
          }
        }
      }
    }
    if(failures)throw Error('Incomplete run');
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
