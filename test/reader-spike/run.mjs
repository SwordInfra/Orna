// Real branded-browser test. CDP is used only for test installation/observation.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, mkdir, cp, writeFile, rm, readdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { fixturePdf } from '../native-pdf-fixture.mjs';
const executable=process.env.ORNA_READER_BROWSER;
const reportPath=process.env.ORNA_READER_REPORT;
assert.ok(executable && reportPath,'Set ORNA_READER_BROWSER and ORNA_READER_REPORT');
const root=await mkdtemp(join(tmpdir(),'orna-reader-spike-'));
const payload=join(root,'extension');
const report={browser:execFileSync(executable,['--version'],{encoding:'utf8'}).trim(),cases:[],status:'failed'};
assert.match(report.browser,/^(Google Chrome|Microsoft Edge)/);
const bytes=fixturePdf('Orna Reader');
// Valid synthetic PDF with a larger comment before the xref table. Tests transport
// and buffering, not representative scan/decode or complex rendering performance.
const marker=Buffer.from('xref\n0 ');
const xref=bytes.indexOf(marker);
assert.ok(xref>0);
const padding=Buffer.from(('%'+ 'x'.repeat(1022)+'\n').repeat(32768));
const largeBytes=Buffer.concat([bytes.subarray(0,xref),padding,
  Buffer.from(bytes.subarray(xref).toString().replace(/startxref\n\d+/, 'startxref\n'+(xref+padding.length)))]);

const counts={}, requestDetails={};
const server=createServer((req,res)=>{
  const path=new URL(req.url,'http://localhost').pathname;
  counts[path]=(counts[path]??0)+1;
  (requestDetails[path]??=[]).push({method:req.method,range:req.headers.range??null});
  if(path==='/login'){res.writeHead(200,{'content-type':'text/html','set-cookie':'fixture_session=ok; HttpOnly; SameSite=Lax; Path=/'});return res.end('<title>Fixture session</title>');}
  if(path==='/auth.pdf'&&!req.headers.cookie?.includes('fixture_session=ok')){res.writeHead(403);return res.end();}
  if(path==='/redirect'){res.writeHead(302,{location:'/suffixless'});return res.end();}
  if(path==='/embedded'){res.writeHead(200,{'content-type':'text/html'});return res.end('<iframe src="/book.pdf"></iframe>');}
  if(path==='/once' && counts[path]>1){res.writeHead(410);return res.end();}
  if(path==='/post' && req.method!=='POST'){res.writeHead(405);return res.end();}
  if(path==='/form'){res.writeHead(200,{'content-type':'text/html'});return res.end('<form action="/post" method="post"><button>Open</button></form>');}
  const data=path==='/large.pdf'?largeBytes:bytes;
  const range=path==='/large.pdf'&&req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
  if(range){
    const start=Number(range[1]), end=range[2]?Math.min(Number(range[2]),data.length-1):data.length-1;
    if(start>end){res.writeHead(416,{'content-range':'bytes */'+data.length});return res.end();}
    res.writeHead(206,{'content-type':'application/pdf','accept-ranges':'bytes','content-range':`bytes ${start}-${end}/${data.length}`,'content-length':end-start+1});
    return res.end(data.subarray(start,end+1));
  }
  res.writeHead(200,{'content-type':'application/pdf','content-length':data.length,
    'cache-control':'no-store',...(path==='/large.pdf'?{'accept-ranges':'bytes'}:{}),...(path==='/download'?{'content-disposition':'attachment; filename="book.pdf"'}:{})});
  res.end(data);
});
let proc,send;
function launch(){
  const p=spawn(executable,['--ozone-platform=x11','--no-sandbox','--disable-dev-shm-usage','--no-first-run','--no-default-browser-check',
    '--disable-background-networking','--remote-debugging-pipe','--enable-unsafe-extension-debugging',
    '--user-data-dir='+join(root,'profile'),'--window-size=1280,900','about:blank'],
    {stdio:['ignore','ignore','pipe','pipe','pipe']});
  proc=p;
  let id=0,buffer='',stderr='';
  const pending=new Map();
  p.stderr.on('data',x=>{stderr=(stderr+x).slice(-3000);});
  p.stdio[4].setEncoding('utf8');
  p.stdio[4].on('data',x=>{
    buffer+=x; let end;
    while((end=buffer.indexOf('\0'))>=0){
      const raw=buffer.slice(0,end);buffer=buffer.slice(end+1);if(!raw)continue;
      const msg=JSON.parse(raw),call=pending.get(msg.id);
      if(call){clearTimeout(call.timer);pending.delete(msg.id);msg.error?call.reject(Error(msg.error.message)):call.resolve(msg.result);}
    }
  });
  const fail=e=>{for(const c of pending.values()){clearTimeout(c.timer);c.reject(e);}pending.clear();};
  p.on('error',fail);p.on('exit',()=>fail(Error('Browser exited: '+stderr)));
  p.stdio[3].on('error',fail);
  return (method,params={},sessionId)=>new Promise((resolve,reject)=>{
    const n=++id,timer=setTimeout(()=>{pending.delete(n);reject(Error('CDP timeout: '+method+'; stderr: '+stderr));},method==='Browser.getVersion'?60000:20000);
    pending.set(n,{resolve,reject,timer});
    p.stdio[3].write(JSON.stringify({id:n,method,params,...(sessionId?{sessionId}:{})})+'\0');
  });
}
async function wait(fn,label,ms=20000){
  const end=Date.now()+ms;let last;
  while(Date.now()<end){try{const result=await fn();if(result)return result;}catch(e){last=e.message;}await sleep(100);}
  throw Error('Timed out: '+label+(last?' ('+last+')':''));
}
async function tab(url){
  const {targetId}=await send('Target.createTarget',{url});
  const {sessionId}=await send('Target.attachToTarget',{targetId,flatten:true});
  return {targetId,sessionId};
}
async function evaluate(tab,expression){
  const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},tab.sessionId);
  if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text);
  return r.result.value;
}
const close=tab=>send('Target.closeTarget',{targetId:tab.targetId});
async function nativePage(label){
  return wait(async()=>{
    const targets=(await send('Target.getTargets',{filter:[{}]})).targetInfos;
    for(const target of targets){
      const edge=target.type==='webview'&&target.url.includes('/edge_pdf/');
      const chrome=target.url.startsWith('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/');
      if(!edge&&!chrome)continue;
      let sessionId;
      try{
        ({sessionId}=await send('Target.attachToTarget',{targetId:target.targetId,flatten:true}));
        const expression=edge?'Number(document.querySelector("#pageselector")?.value)||null':"(()=>{const v=document.querySelector('pdf-viewer');return v?.getLoadSucceededForTesting?.()?v.viewport.getMostVisiblePage()+1:null;})()";
        const page=await evaluate({sessionId},expression);
        if(Number.isInteger(page)&&page>0)return page;
      }catch{}finally{if(sessionId)await send('Target.detachFromTarget',{sessionId}).catch(()=>{});}
    }
    return null;
  },label,30000);
}
function pass(name,details={}){report.cases.push({name,...details});console.log('PASS',name,JSON.stringify(details));}
try{
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  await mkdir(join(payload,'reader'),{recursive:true});
  await cp('vendor',join(payload,'vendor'),{recursive:true});
  await cp('test/reader-spike/viewer.html',join(payload,'reader/viewer.html'));
  await cp('test/reader-spike/viewer.mjs',join(payload,'reader/viewer.mjs'));
  await writeFile(join(payload,'control.html'),'<!doctype html><title>Reader spike control</title>');
  await writeFile(join(payload,'manifest.json'),JSON.stringify({
    manifest_version:3,name:'Orna Reader test only',version:'0.0.1',permissions:['storage','tabs'],
    host_permissions:['http://127.0.0.1/*'],
    mime_types_handler:{'application/pdf':{handler_url:'reader/viewer.html',can_embed:false,enabled:false}},
    content_security_policy:{extension_pages:"script-src 'self' 'wasm-unsafe-eval'; object-src 'self';"}
  }));
  const file=join(root,'local.pdf');await writeFile(file,bytes);
  send=launch();
  await send('Browser.getVersion');
  const {id}=await send('Extensions.loadUnpacked',{path:payload});
  const base='chrome-extension://'+id;
  const control=await tab(base+'/control.html');
  const ctl=expr=>evaluate(control,expr);
  await wait(()=>ctl('typeof chrome.storage?.local?.get==="function"'),'control page');
  const hasApi=await ctl('Boolean((globalThis.browser?.mimeHandler??chrome.mimeHandler)?.getStreamInfo)');
  report.mimeHandler=hasApi;
  const set=async(eligible,fail=false)=>ctl('chrome.storage.local.set('+JSON.stringify({eligible,fail,result:null})+')');
  const get=()=>ctl('chrome.storage.local.get("result").then(x=>x.result)');
  const waitResult=async(state)=>{
    const r=await wait(async()=>{const r=await get();return r && (r.state===state||r.state==='error')&&r;},state);
    assert.equal(r.state,state,JSON.stringify(r));return r;
  };
  const options=()=>ctl('(globalThis.browser?.mimeHandler??chrome.mimeHandler).getMimeHandlerOptions("application/pdf")');
  const enable=async value=>{
    await ctl('(globalThis.browser?.mimeHandler??chrome.mimeHandler).setMimeHandlerOptions("application/pdf",'+JSON.stringify({enabled:value})+')');
    assert.equal((await options()).enabled,value);
  };
  const run=async(name,url,initial=1,expectedBytes=bytes.length)=>{
    await set(true);
    const t=await tab(url);
    try{
      const r=await waitResult('advanced');
      assert.equal(r.initialPage,initial);assert.equal(r.total,12);
      assert.equal(r.page,initial===1?2:1);assert.match(r.text,new RegExp('page '+initial+'$'));
      assert.equal(r.bytes,expectedBytes);pass(name,r);
      return r;
    }finally{await close(t);}
  };
  // Explicit authorized extension route is a separate capability, not proof of transparent interception.
  if(hasApi){
    report.initialHandlerEnabled=(await options()).enabled;
    report.manifestDefaultOffHonored=report.initialHandlerEnabled===false;
    assert.equal(report.initialHandlerEnabled,false,'manifest default disabled');
    await set(false);
    const initiallyNative=await tab(origin+'/initial-native');
    try{const page=await nativePage('initial disabled native PDF');assert.equal(await get(),null);pass('initial manifest disabled native viewer renders',{page});}
    finally{await close(initiallyNative);}
    await enable(true);
    await set(false);
    const denied=await tab(origin+'/denied');
    try{const r=await waitResult('denied');const page=await nativePage('native after denied');pass('entry fails closed before stream fetch',{...r,nativePage:page,requests:requestDetails['/denied']});}finally{await close(denied);}
    await enable(false);
  }
  await run('explicit extension route',base+'/reader/viewer.html?source='+encodeURIComponent(origin+'/book.pdf#page=3'),3);
  if(!hasApi){
    report.status='mime-api-unavailable';
  }else{
    await enable(true);
    await run('online PDF',origin+'/book.pdf');
    await run('redirected PDF',origin+'/redirect');
    const login=await tab(origin+'/login');
    try{await wait(()=>evaluate(login,'document.title==="Fixture session"'),'cookie session ready');}
    finally{await close(login);}
    await run('authenticated cookie PDF',origin+'/auth.pdf');
    assert.equal(counts['/auth.pdf'],1);
    await run('32 MiB range-capable PDF',origin+'/large.pdf',1,largeBytes.length);
    pass('large transport request shape',{requests:requestDetails['/large.pdf']});
    // The MIME stream's original URL may omit the fragment; test actual browser anchor handling.
    const anchorUrl=origin+'/anchor.pdf#page=7';
    await set(true);
    const anchor=await tab(anchorUrl);
    try{
      const r=await waitResult('advanced');
      pass('MIME page anchor observation',{initialPage:r.initialPage,originalUrl:r.originalUrl,expectedPage:7,anchorHonored:r.initialPage===7});
    }finally{await close(anchor);}
    await set(true);
    const beforeEmbed=counts['/book.pdf']??0;
    const embedded=await tab(origin+'/embedded');
    try{
      await wait(()=>counts['/book.pdf']>beforeEmbed,'embedded PDF request');
      await sleep(1200);assert.equal(await get(),null);
      pass('can_embed:false excludes iframe');
    }finally{await close(embedded);}
    const downloads=join(root,'downloads');await mkdir(downloads);
    await send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:downloads,eventsEnabled:true});
    await set(true);
    const download=await tab(origin+'/download');
    try{
      await wait(async()=>{const files=await readdir(downloads);return files.includes('book.pdf')&&(await stat(join(downloads,'book.pdf'))).size===bytes.length;},'attachment saved');
      assert.equal(await get(),null);pass('attachment downloads without MIME interception');
    }finally{
      // Attachment navigation may close its new tab automatically.
      const targets=(await send('Target.getTargets',{filter:[{}]})).targetInfos;
      if(targets.some(t=>t.targetId===download.targetId))await close(download).catch(error=>{if(!/No target with given id found/i.test(error.message))throw error;});
    }
    const suffixless=await run('suffixless PDF',origin+'/suffixless');
    assert.equal(suffixless.originalUrl,origin+'/suffixless');
    await run('local PDF without explicit file access',pathToFileURL(file).href);
    const single=await run('single-use PDF',origin+'/once');assert.equal(counts['/once'],1);
    assert.equal(single.originalUrl,origin+'/once');
    await set(true);
    const form=await tab(origin+'/form');
    try{
      await wait(()=>evaluate(form,'Boolean(document.querySelector("form"))'),'POST form');
      await evaluate(form,'document.querySelector("form").submit()').catch(()=>{});
      const post=await waitResult('advanced');
      assert.equal(post.originalUrl,origin+'/post');assert.equal(counts['/post'],1);pass('POST PDF',post);
    }finally{await close(form);}
    await set(true,true);
    const fallback=await tab(origin+'/fallback');
    try{await waitResult('fallback');const page=await nativePage('native viewer after complete stream fallback');
      const requests=requestDetails['/fallback'];
      // Chrome documents buffered reuse. Edge may refetch despite a completed stream; record the observed behavior, not parity.
      if(report.browser.startsWith('Google Chrome'))assert.equal(requests.length,1);
      pass('fallback native viewer renders',{page,requests,bufferReused:requests.length===1});}finally{await close(fallback);}
    await enable(false);
    await set(true);
    const native=await tab(origin+'/native');
    try{
      await wait(()=>counts['/native']>0,'native request');const page=await nativePage('native viewer with disabled handler');
      assert.equal(await get(),null);pass('disabled handler native viewer renders',{page});
    }finally{await close(native);}
    await enable(true);
    await run('re-enabled handler',origin+'/again');
    await enable(false);
    report.status='passed';
  }
}catch(error){report.error=String(error.stack??error);throw error;}
finally{
  await writeFile(reportPath,JSON.stringify({...report,requests:counts,requestDetails},null,2)+'\n');
  console.log(JSON.stringify(report,null,2));
  if(send)await send('Browser.close').catch(()=>{});
  if(proc&&proc.exitCode===null){proc.kill('SIGTERM');await Promise.race([new Promise(r=>proc.once('exit',r)),sleep(2000)]);}
  server.closeAllConnections();await new Promise(r=>server.close(r));
  await rm(root,{recursive:true,force:true,maxRetries:3});
}
