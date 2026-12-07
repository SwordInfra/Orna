// Playwright's waitForFunction checks the predicate's immediate truthiness,
// so a Promise can end the wait even when its resolved value is false.
// Poll from Node instead, where page.evaluate awaits the browser promise.
import {setTimeout as delay} from 'node:timers/promises';
import {performance} from 'node:perf_hooks';
export async function waitForAsync(page, predicate, arg, {timeout=15000,polling=50}={}) {
  const deadline=performance.now()+timeout;
  do {
    const result=await page.evaluate(predicate,arg);
    if(result) return result;
    const remaining=deadline-performance.now();
    if(remaining<=0) break;
    await delay(Math.min(polling,remaining));
  } while(performance.now()<deadline);
  throw new Error('Async browser condition timed out: '+predicate.toString());
}

// Chrome can report a completed load before Playwright attaches the Page.
export async function waitForContextPage(context, url, {timeout=15000,polling=50}={}) {
  const deadline=performance.now()+timeout;
  do {
    const page=context.pages().find(p=>!p.isClosed()&&p.url()===url);
    if(page) return page;
    const remaining=deadline-performance.now();
    if(remaining<=0) break;
    await delay(Math.min(polling,remaining));
  } while(performance.now()<deadline);
  throw new Error('Context page discovery timed out: '+url);
}

// Account switches can return the previous unavailable snapshot while the
// automatic refresh owns the cloud queue. Recheck the actual server-backed
// mode, without forcing consent or accepting a permanently unavailable state.
export async function waitForCloudMode(readStatus,mode,{timeout=45000,polling=500}={}){
  if(!['off','orna_cloud'].includes(mode))throw Error('Invalid expected cloud mode');
  const expected=mode==='off'?'disabled':'enabled',deadline=performance.now()+timeout;
  let last={};
  const safe=(value,allowed)=>allowed.includes(value)?value:'unknown';
  do{
    last=await readStatus()||{};
    if(last.state===expected&&last.mode===mode&&last.syncState!=='syncing')return last;
    const remaining=deadline-performance.now();
    if(remaining<=0)break;
    await delay(Math.min(polling,remaining));
  }while(performance.now()<deadline);
  throw Error('Cloud mode '+mode+' not ready: '+JSON.stringify({
    state:safe(last.state,['enabled','disabled','unavailable','signed-out','account-changed','unsupported']),
    mode:safe(last.mode,['off','orna_cloud']),
    syncState:safe(last.syncState,['idle','never','syncing','success','error','offline']),
    consentRequired:last.consentRequired===true
  }));
}
