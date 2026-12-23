import test from 'node:test';
import assert from 'node:assert/strict';
import {readPdfData, createCoverWatchdog} from '../src/cover-transfer.mjs';

function fakeClock(){
  let now=0,next=0;const tasks=new Map();
  return {
    setTimeout(fn,ms){const id=++next;tasks.set(id,{fn,at:now+ms});return id;},
    clearTimeout(id){tasks.delete(id);},
    advance(ms){const end=now+ms;for(;;){const due=[...tasks].filter(([,t])=>t.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];if(!due)break;tasks.delete(due[0]);now=due[1].at;due[1].fn();}now=end;},
    pending(){return tasks.size;}
  };
}
test('download can exceed original timeout while real byte progress continues',async()=>{
  const clock=fakeClock(),progress=[];
  let reads=0;
  const data=await readPdfData('https://example.test/book.pdf',{
    timers:clock,idleMs:20,onProgress:bytes=>progress.push(bytes),
    fetcher:async(_url,{signal})=>({ok:true,headers:new Headers(),body:{getReader:()=>({
      async read(){clock.advance(15);assert.equal(signal.aborted,false);return reads++<3?{value:new Uint8Array([reads]),done:false}:{done:true};},
      async cancel(){}
    })}})
  });
  assert.deepEqual([...data],[1,2,3]);
  assert.deepEqual(progress,[1,2,3]);
  assert.equal(clock.pending(),0);
});
test('zero-byte chunks do not reset the download inactivity deadline',async()=>{
  const clock=fakeClock();let reads=0;
  await assert.rejects(readPdfData('https://example.test/book.pdf',{
    timers:clock,idleMs:20,fetcher:async(_url,{signal})=>({ok:true,headers:new Headers(),body:{getReader:()=>({
      async read(){clock.advance(11);if(signal.aborted)throw signal.reason;return {value:new Uint8Array(reads++===0?1:0),done:false};},
      async cancel(){}
    })}})
  }),/PDF 下载停滞超时/);
  assert.equal(clock.pending(),0);
});
test('outer watchdog resets only on increasing bytes or newly obtained page count',()=>{
  const clock=fakeClock();let timedOut=0;
  const watchdog=createCoverWatchdog(()=>timedOut++,{timers:clock,idleMs:45});
  clock.advance(40);watchdog.report({bytes:100});
  clock.advance(40);watchdog.report({bytes:200});
  clock.advance(40);watchdog.report({pageCount:1000});
  assert.equal(watchdog.pageCount,1000);
  clock.advance(30);watchdog.report({bytes:200,pageCount:1000});
  clock.advance(15);assert.equal(timedOut,1);
  watchdog.stop();assert.equal(clock.pending(),0);
});

test('external cancellation interrupts the current download and clears its watchdog',async()=>{
  const clock=fakeClock(),controller=new AbortController();
  let cancelled=false;
  await assert.rejects(readPdfData('https://example.test/book.pdf',{
    timers:clock,signal:controller.signal,fetcher:async(_url,{signal})=>({ok:true,headers:new Headers(),body:{getReader:()=>({
      async read(){controller.abort(Error('Cover rendering cancelled'));signal.throwIfAborted();},
      async cancel(){cancelled=true;}
    })}})
  }),/Cover rendering cancelled/);
  assert.equal(cancelled,true);assert.equal(clock.pending(),0);
});


test('cloud cover downloads omit credentials and refuse redirects without changing source downloads',async()=>{
  const seen=[];const fetcher=async(_url,opts)=>{seen.push(opts);return new Response('%PDF-');};
  await readPdfData('https://swordlab.dev/api/orna/v1/pdf/key/content?ticket=a.b.c',{fetcher,credentials:'omit'});
  await readPdfData('https://example.test/book.pdf',{fetcher});
  assert.equal(seen[0].credentials,'omit');assert.equal(seen[0].redirect,'error');
  assert.equal(seen[0].referrerPolicy,'no-referrer');assert.equal(seen[0].cache,'no-store');
  assert.equal(seen[1].credentials,'include');assert.equal(seen[1].redirect,'follow');
});
