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
