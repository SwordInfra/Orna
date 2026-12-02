import {readAutomationPage,classifyAutomationSamples,hasCompleteAutomationEvidence} from './chrome-automation-probe.mjs';
import {installViewportProbe,readViewportProbe,classifyViewportSamples,estimateUniformScroll,hasGeometryCollision,classifyOuterScroll} from './chrome-viewport-probe.mjs';
import {waitForRecognizedPage,confirmOptionalAccess,scrollNativePage,waitForUpgradeRegistration} from './chrome-acceptance-wait.mjs';
import {fixturePdf} from './native-pdf-fixture.mjs';
import {replaceUpgradePayload} from './upgrade-retention-evidence.mjs';
// Real Google Chrome stable, using a disposable profile and the exact direct
// distribution payload. CDP is test instrumentation, never a product API.
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm,readdir,cp} from 'node:fs/promises';
import {tmpdir,hostname} from 'node:os';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createServer} from 'node:http';
import {setTimeout as sleep} from 'node:timers/promises';

export async function runChromeNative({acceptance,prepareManifest,oldPayload}={}){
const pageActionProbe=process.env.ORNA_CHROME_PDFIUM_ACTION_PROBE==='1';
const apiProbe=process.env.ORNA_CHROME_PAGE_API_PROBE==='1';
const viewportProbe=process.env.ORNA_CHROME_VIEWPORT_PROBE==='1';
const viewportWorld=process.env.ORNA_CHROME_VIEWPORT_WORLD||'ISOLATED';
assert.ok(['ISOLATED','MAIN'].includes(viewportWorld));
const automationProbe=process.env.ORNA_CHROME_AUTOMATION_PROBE==='1';
const crossSmoke=process.env.ORNA_CHROME_CROSS_SMOKE==='1';
const visualAcceptance=process.env.ORNA_CHROME_VISUAL_ACCEPTANCE==='1'||crossSmoke||Boolean(acceptance);
const executable=process.env.ORNA_CHROME_EXECUTABLE||'/usr/bin/google-chrome-stable';
const temp=await mkdtemp(join(tmpdir(),'orna-chrome-native-'));
const profile=join(temp,'profile'),payload=join(temp,'extension');
const candidate=join(temp,'candidate');
const report={browser:execFileSync(executable,['--version'],{encoding:'utf8'}).trim(),scope:'Google Chrome stable / isolated Linux profile / local PDF fixtures / real Orna distribution',cases:[],result:'failed'};
assert.match(report.browser,/^Google Chrome /);
const passed=(name,details={})=>{report.cases.push({name,...details});console.log('PASS',name,JSON.stringify(details));};
const bytes=fixturePdf(),file=join(temp,'local.pdf');
const actionBytes=pageActionProbe?fixturePdf('Page action test',{pageOpenAction:true}):null;
const positiveBytes=pageActionProbe?fixturePdf('Document action test',{documentOpenAction:true}):null;
const server=createServer((req,res)=>{
  if(pageActionProbe&&['/page-action.pdf','/document-action.pdf'].includes(req.url)){
    const body=req.url==='/page-action.pdf'?actionBytes:positiveBytes;
    res.writeHead(200,{'content-type':'application/pdf','content-length':body.length,'cache-control':'no-store'});
    return res.end(body);
  }
  if(req.url==='/book.pdf'){res.writeHead(200,{'content-type':'application/pdf','content-length':bytes.length,'cache-control':'no-store'});return res.end(bytes);}
  if(viewportProbe&&['/embed','/iframe'].includes(req.url)){
    const tag=req.url==='/embed'?'<embed type="application/pdf" src="/book.pdf#page=2" width="100%" height="100%">':'<iframe src="/book.pdf#page=2" width="100%" height="100%" style="border:0"></iframe>';
    res.writeHead(200,{'content-type':'text/html'});return res.end('<!doctype html><style>html,body{margin:0;width:100%;height:100%;overflow:hidden}</style>'+tag);
  }
  if(viewportProbe&&req.url==='/scroll-control'){
    res.writeHead(200,{'content-type':'text/html'});return res.end('<!doctype html><body style="height:4000px">Outer scroll control</body>');
  }
  res.writeHead(200,{'content-type':'text/html'});res.end('<title>Orna web fixture</title>');
});
let chrome,portal;
const chooserReady=join(temp,"portal-ready"),chooserReceipt=join(temp,"portal-receipt");
async function wait(fn,label,ms=30000){
  const end=Date.now()+ms;let error;
  while(Date.now()<end){try{const result=await fn();if(result)return result;}catch(e){error=e.message;}await sleep(200);}
  throw Error('Timed out: '+label+(error?' ('+error+')':''));
}
function launch(){
  // Chrome 137+ disallows --load-extension in official builds. Use the
  // actual extensions manager's Load unpacked via the isolated XDG portal.
  const p=spawn(executable,['--ozone-platform=x11','--no-sandbox','--disable-dev-shm-usage','--no-first-run','--no-default-browser-check','--disable-background-networking','--remote-debugging-pipe','--enable-unsafe-extension-debugging','--user-data-dir='+profile,'--lang=en-US','--window-size=1200,850','about:blank'],{stdio:['ignore','ignore','pipe','pipe','pipe']});
  let id=0,buffer='',stderr='';const pending=new Map();
  p.stderr.on('data',x=>{stderr=(stderr+x).slice(-4000);});
  p.stdio[4].setEncoding('utf8');
  p.stdio[4].on('data',x=>{
    buffer+=x;let end;
    while((end=buffer.indexOf('\0'))>=0){
      const raw=buffer.slice(0,end);buffer=buffer.slice(end+1);if(!raw)continue;
      const msg=JSON.parse(raw),call=pending.get(msg.id);
      if(call){clearTimeout(call.timer);pending.delete(msg.id);msg.error?call.reject(Error(msg.error.message)):call.resolve(msg.result);}
    }
  });
  const fail=error=>{for(const c of pending.values()){clearTimeout(c.timer);c.reject(error);}pending.clear();};
  p.on('error',fail);p.on('exit',()=>fail(Error('Chrome exited: '+stderr)));
  p.stdio[3].on('error',fail);
  const send=(method,params={},sessionId,timeout=10000)=>new Promise((resolve,reject)=>{
    if(p.exitCode!==null)return reject(Error('Chrome exited: '+stderr));
    const n=++id,timer=setTimeout(()=>{pending.delete(n);reject(Error('CDP timeout: '+method));},timeout);
    pending.set(n,{resolve,reject,timer});p.stdio[3].write(JSON.stringify({id:n,method,params,...(sessionId?{sessionId}:{})})+'\0');
  });
  return {send,async stop(){
    await send('Browser.close').catch(()=>{});
    if(p.exitCode===null){await Promise.race([new Promise(r=>p.once('exit',r)),sleep(3000)]);}
    if(p.exitCode===null){p.kill('SIGKILL');await new Promise(r=>p.once('exit',r));}
  }};
}
const targets=async()=> (await chrome.send('Target.getTargets',{filter:[{}]})).targetInfos;
const attach=async targetId=>(await chrome.send('Target.attachToTarget',{targetId,flatten:true})).sessionId;
async function evaluate(sessionId,expression){
  const result=await chrome.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},sessionId);
  if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);
  return result.result.value;
}
async function newTab(url){
  const {targetId}=await chrome.send('Target.createTarget',{url});
  return {targetId,sessionId:await attach(targetId)};
}
const closeTab=targetId=>chrome.send('Target.closeTarget',{targetId});
const viewerId='mhjfbmdgcfjbbpaeojofohoefgiehjai';
async function viewer(){
  for(const t of await targets()){
    if(!t.url.startsWith('chrome-extension://'+viewerId+'/'))continue;
    let sid;
    try{
      sid=await attach(t.targetId);
      const page=await evaluate(sid,`(()=>{const v=document.querySelector('pdf-viewer');if(!v||!v.getLoadSucceededForTesting?.())return null;return v.viewport.getMostVisiblePage()+1;})()`);
      if(Number.isInteger(page)&&page>0)return {page,targetId:t.targetId};
    }catch{}finally{if(sid)await chrome.send('Target.detachFromTarget',{sessionId:sid}).catch(()=>{});}
  }
  return null;
}
async function visiblePage(label,expected){
  return wait(async()=>{const v=await viewer();return v&&(expected===undefined||v.page===expected)&&v;},label);
}
// Test-only public extension API probe. The external CDP harness supplies
// ground truth; all candidate observations come from the extension itself.
// Never attach to protected PDF frames or attempt to bypass denied access.
async function observePageApi(lib,url,label,expected){
  if(!apiProbe)return;
  const sample={label,expected,result:'unverified'};
  try{
    const result=await evaluate(lib.sessionId,`(async()=>{
      const url=${JSON.stringify(url)};
      const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
      if(!tab||tab.url?.split('#')[0]!==url.split('#')[0])throw Error('PDF is not active');
      const out={};
      try{
        const frames=await chrome.webNavigation.getAllFrames({tabId:tab.id});
        out.navigation={frames:frames.map(f=>({frameId:f.frameId,scheme:f.url.split(':')[0]}))};
      }catch(e){out.navigation={error:e.message};}
      try{
        const results=await chrome.scripting.executeScript({target:{tabId:tab.id,allFrames:true},func:()=>{
          const viewer=document.querySelector('pdf-viewer');
          const scroller=document.scrollingElement;
          return {viewerPresent:!!viewer,scrollTop:scroller?.scrollTop??null,scrollHeight:scroller?.scrollHeight??null,viewportHeight:innerHeight,historyStatePresent:history.state!==null,historyStateKeys:history.state&&typeof history.state==='object'?Object.keys(history.state):[]};
        }});
        out.scripting=results.map(r=>({frameId:r.frameId,...r.result}));
      }catch(e){out.scripting={error:e.message};}
      const target={tabId:tab.id};
      let attached=false;
      try{
        await chrome.debugger.attach(target,'1.3');attached=true;
        const tree=await chrome.debugger.sendCommand(target,'Accessibility.getFullAXTree');
        const controls=tree.nodes.filter(n=>n.name?.value==='Page number').map(n=>({role:n.role?.value,value:n.value?.value}));
        out.accessibility={nodeCount:tree.nodes.length,controls};
        const [current]=await chrome.tabs.query({active:true,windowId:tab.windowId});
        if(current?.id!==tab.id||current.url!==tab.url)throw Error('active PDF changed');
      }catch(e){out.accessibility={error:e.message};}
      finally{if(attached)await chrome.debugger.detach(target).catch(()=>{});}
      return out;
    })()`);
    Object.assign(sample,result);
    const controls=result.accessibility?.controls??[];
    const pages=controls.map(c=>Number(c.value)).filter(p=>Number.isSafeInteger(p)&&p>0);
    sample.result=pages.length===1&&pages[0]===expected?'matched':'no-verified-page';
  }catch(error){sample.error=error.message;}
  (report.pageApiProbe??=[]).push(sample);
  console.log('PAGE_API_PROBE',JSON.stringify(sample));
}
// Check the documented session API only after closing a synthetic PDF.
// A restored viewer is measured by the external test oracle, not by the
// extension. A stale URL fragment must never be interpreted as progress.
async function observeSessionRestore(lib,url,previousPage){
  if(!apiProbe)return;
  const sample={previousPage,result:'unverified'};
  let restoredTarget;
  try{
    const entry=await wait(()=>evaluate(lib.sessionId,`chrome.sessions.getRecentlyClosed({maxResults:25}).then(items=>{
      const tab=items.find(item=>item.tab?.url===${JSON.stringify(url)})?.tab;
      return tab?{id:tab.sessionId,url:tab.url,keys:Object.keys(tab).sort()}:null;
    })`),'closed PDF session',10000);
    sample.urlFragment=new URL(entry.url).hash;
    sample.publicTabFields=entry.keys;
    const result=await evaluate(lib.sessionId,`chrome.sessions.restore(${JSON.stringify(entry.id)}).then(s=>({tabId:s.tab?.id,url:s.tab?.url}))`);
    if(!Number.isInteger(result.tabId))throw Error('No restored tab');
    restoredTarget=await wait(async()=>(await targets()).find(t=>t.type==='page'&&t.url===url),'restored session tab');
    sample.restoredPage=(await visiblePage('restored session native PDF')).page;
    sample.result=sample.restoredPage===previousPage?'viewer-restored-page':'viewer-did-not-restore-page';
  }catch(error){sample.error=error.message;}
  finally{
    if(restoredTarget){
      await closeTab(restoredTarget.targetId);
      await wait(async()=>!(await viewer()),'restored session viewer closed');
    }
  }
  (report.sessionProbe??=[]).push(sample);
  console.log('SESSION_PROBE',JSON.stringify(sample));
}
// Native counter is accessed only by the existing external CI test oracle,
// following Chromium's own PDF JavaScript tests. Never a product transport.
async function investigatePdfiumActions(origin){
  const rows=[];
  for(const [label,path] of [['plain','/book.pdf'],['document-action','/document-action.pdf'],['page-action','/page-action.pdf']]){
    const tab=await openPdf(origin+path+'#page=2');
    const row={label,samples:[]};
    try{
      await visiblePage(label+' initial page',2);
      const read=async()=>{
        const native=await viewer();
        assert.ok(native);
        const sid=await attach(native.targetId);
        try{
          return await evaluate(sid,'(()=>{const v=document.querySelector("pdf-viewer");return {page:v.viewport.getMostVisiblePage()+1,beeps:Number.isInteger(v.beepCount)?v.beepCount:null};})()');
        }finally{await chrome.send('Target.detachFromTarget',{sessionId:sid}).catch(()=>{});}
      };
      await sleep(500);
      row.samples.push({operation:'initial',...await read()});
      const actual=await scrollNativePage({
        readPage:async()=>(await viewer())?.page,expected:2,targetPage:3,
        scroll:async(direction,notches)=>{
          const windows=execFileSync('xdotool',['search','--onlyvisible','--class','google-chrome'],{encoding:'utf8'}).trim().split(/\s+/);
          execFileSync('xdotool',['windowfocus','--sync',windows.at(-1),'mousemove','--window',windows.at(-1),'650','450','click','--repeat',String(notches),'--delay','100',direction>0?'5':'4']);
        }
      });
      await sleep(500);
      row.samples.push({operation:'scroll',expected:actual,...await read()});
      await sleep(1500);
      row.scrollSettled=await read();
      if(label==='page-action'){
        row.wheelBoundary=[];
        const windows=execFileSync('xdotool',['search','--onlyvisible','--class','google-chrome'],{encoding:'utf8'}).trim().split(/\s+/);
        for(let i=0;i<8;i++){
          execFileSync('xdotool',['windowfocus','--sync',windows.at(-1),'mousemove','--window',windows.at(-1),'650','450','click','5']);
          await sleep(450);
          row.wheelBoundary.push(await read());
        }
      }
      for(const target of [7,2,9]){
        const native=await viewer();
        assert.ok(native);
        const sid=await attach(native.targetId);
        try{
          await evaluate(sid,'document.querySelector("pdf-viewer").viewport.goToPage('+String(target-1)+')');
        }finally{await chrome.send('Target.detachFromTarget',{sessionId:sid}).catch(()=>{});}
        await visiblePage(label+' jump '+target,target);
        await sleep(500);
        row.samples.push({operation:'jump',expected:target,...await read()});
      }
      assert.ok(row.samples.every(s=>Number.isInteger(s.beeps)),'counter available in test oracle');
      row.deltas=row.samples.slice(1).map((s,i)=>s.beeps-(i===1?(row.wheelBoundary?.at(-1)??row.scrollSettled).beeps:row.samples[i].beeps));
    }catch(error){row.error=error.message;}
    finally{await closeTab(tab.targetId);await wait(async()=>!(await viewer()),'action viewer closed');}
    rows.push(row);
    console.log('PDFIUM_ACTION_PROBE',JSON.stringify(row));
  }
  report.pdfiumActionProbe=rows;
  assert.ok(rows.every(r=>!r.error),'all synthetic action scenarios executed');
  const [plain,positive,action]=rows;
  const validControls=plain.samples.every(s=>s.beeps===0)&&positive.samples[0].beeps>0&&positive.deltas.every(n=>n===0);
  report.pdfiumActionConclusion={validControls,pageOpenObserved:validControls&&action.deltas.every(n=>n>0)};
  console.log('PDFIUM_ACTION_CONCLUSION',JSON.stringify(report.pdfiumActionConclusion));
  assert.ok(validControls,'PDF JavaScript document-action positive and plain negative controls');
}
// External CDP is used only as the ground-truth oracle. Candidate messages
// come from standard extension scripting of the top-level document.
async function probeViewportJumps(execute,model){
  const samples=[];
  for(const targetPage of [7,2,9]){
    const current=await viewer();
    assert.ok(current,'native viewer available for jump');
    const sid=await attach(current.targetId);
    try{
      // External test driver only: exercise an immediate native jump, not a
      // candidate data source. The candidate only sees public embed messages.
      await evaluate(sid,'document.querySelector("pdf-viewer").viewport.goToPage('+String(targetPage-1)+')');
    }finally{await chrome.send('Target.detachFromTarget',{sessionId:sid}).catch(()=>{});}
    await visiblePage('jump to '+targetPage,targetPage);
    await sleep(500);
    const batch=await execute(readViewportProbe);
    model=estimateUniformScroll(model,batch.messages,batch.dropped);
    const last=batch.messages.filter(m=>m.type==='viewport').at(-1);
    samples.push({expected:targetPage,estimatedPage:model.page,estimateReason:model.reason,dropped:batch.dropped,eventCount:batch.messages.length,outer:batch.outer,messages:last?[last]:[]});
  }
  return {samples,matched:samples.every(s=>s.estimatedPage===s.expected),geometryCollision:hasGeometryCollision(samples),outerScroll:classifyOuterScroll(samples)};
}
async function investigateViewportBridge(lib,origin,url,localUrl,id){
  const embedded=[['same-origin-embed',origin+'/embed'],['same-origin-iframe',origin+'/iframe']];
  const cases=[['online',url+'#page=2'],['local',localUrl+'#page=2'],...embedded];
  if(viewportWorld==='MAIN'){
    const wrapper='chrome-extension://'+id+'/research-pdf-embed.html';
    cases.push(['extension-packaged-embed',wrapper+'?kind=packaged'],['extension-http-blob-embed',wrapper+'?kind=blob&source='+encodeURIComponent(url)]);
  }
  report.viewportWorld=viewportWorld;
  const evidence=[];
  for(const [label,address] of cases){
    const tab=await openPdf(address);
    const row={label,samples:[]};
    const wrapper=label.startsWith('extension-');
    try{
      if(wrapper){
        await wait(()=>evaluate(tab.sessionId,'globalThis.researchReady'),'extension fixture prepared',10000);
        row.wrapperSetup=await evaluate(tab.sessionId,'globalThis.researchReady');
        if(row.wrapperSetup.error)throw Error(row.wrapperSetup.error);
      }
      if(wrapper){
        try{await wait(async()=>{const v=await viewer();return v?.page===2&&v;},'wrapper native PDF page 2',12000);}
        catch(error){row.result='native-load-unverified';throw error;}
      }else await visiblePage(label+' initial native page',2);
      await chrome.send('Page.bringToFront',{},tab.sessionId);
      const execute=async fn=>wrapper?evaluate(tab.sessionId,'globalThis.researchProbe.'+fn.name+'()'):evaluate(lib.sessionId,`(async()=>{
        const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
        if(!tab||tab.url!==${JSON.stringify(address)})throw Error('unexpected active test tab');
        const [result]=await chrome.scripting.executeScript({target:{tabId:tab.id},world:${JSON.stringify(viewportWorld)},func:${fn.toString()}});
        return result.result;
      })()`);
      row.capability=await execute(installViewportProbe);
      await sleep(500);
      // Flush startup messages; never treat the initial URL as a page result.
      const initial=await execute(readViewportProbe);
      row.initialMessages=initial.messages;
      row.initialDropped=initial.dropped;
      row.initialOuter=initial.outer;
      // Use only the requested URL/fixture anchor, never oracle feedback.
      let model={page:2,previous:null};
      if(initial.dropped)model={page:null,previous:null,reason:'events-dropped'};
      else if(initial.messages.some(m=>m.type==='viewport'))model=estimateUniformScroll(model,initial.messages,0);
      let previous=2;
      for(const targetPage of [3,5,4,2]){
        const messages=[];
        let dropped=0,outer;
        const outerEvents={};
        const drain=async()=>{
          const batch=await execute(readViewportProbe);
          messages.push(...batch.messages);
          dropped+=batch.dropped;
          outer=batch.outer;
          for(const [key,value] of Object.entries(outer?.events??{}))outerEvents[key]=(outerEvents[key]??0)+value;
        };
        const actual=await scrollNativePage({
          readPage:async()=>(await viewer())?.page,
          expected:previous,targetPage,
          scroll:async(direction,notches)=>{
            const windows=execFileSync('xdotool',['search','--onlyvisible','--class','google-chrome'],{encoding:'utf8'}).trim().split(/\s+/);
            execFileSync('xdotool',['windowfocus','--sync',windows.at(-1),'mousemove','--window',windows.at(-1),'650','450','click','--repeat',String(notches),'--delay','100',direction>0?'5':'4']);
            await drain();
          }
        });
        await sleep(400);
        await drain();
        model=estimateUniformScroll(model,messages,dropped);
        // Preserve intervening observations as research evidence, separately
        // from the final settled message for this actual page.
        const last=messages.filter(m=>m.type==='viewport').at(-1);
        row.samples.push({expected:actual,messages:last?[last]:[],events:messages,dropped,outer:{offsets:outer?.offsets,events:outerEvents},estimatedPage:model.page,estimateReason:model.reason});
        previous=actual;
      }
      row.result=classifyViewportSamples(row.samples);
      row.outerScroll=classifyOuterScroll(row.samples);
      row.continuousScrollModel={
        matched:row.samples.every(s=>s.estimatedPage===s.expected),
        samples:row.samples.map(({expected,estimatedPage,dropped,estimateReason})=>({expected,estimatedPage,dropped,estimateReason}))
      };
      if(viewportWorld==='MAIN'){
        row.directJumps=await probeViewportJumps(execute,model);
      }
    }catch(error){row.result=row.result==='native-load-unverified'?row.result:'experiment-error';row.error=error.message;}
    finally{await closeTab(tab.targetId);await wait(async()=>!(await viewer()),'probe viewer closed');}
    evidence.push(row);
    console.log('VIEWPORT_BRIDGE_PROBE',JSON.stringify(row));
  }
  report.viewportBridgeProbe=evidence;
  if(viewportWorld==='MAIN'){
    const address=origin+'/scroll-control',tab=await openPdf(address);
    try{
      const execute=async fn=>evaluate(lib.sessionId,`(async()=>{
        const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
        if(!tab||tab.url!==${JSON.stringify(address)})throw Error('unexpected control tab');
        const [result]=await chrome.scripting.executeScript({target:{tabId:tab.id},world:'MAIN',func:${fn.toString()}});
        return result.result;
      })()`);
      await wait(()=>evaluate(tab.sessionId,'document.readyState==="complete"'),'outer scroll control ready');
      await execute(installViewportProbe);
      const initial=await execute(readViewportProbe);
      await evaluate(tab.sessionId,'window.scrollTo(0,500)');
      await sleep(300);
      const final=await execute(readViewportProbe);
      report.outerScrollPositiveControl={initial:initial.outer,final:final.outer};
      console.log('OUTER_SCROLL_POSITIVE_CONTROL',JSON.stringify(report.outerScrollPositiveControl));
      assert.equal(initial.outer.offsets.windowY,0);
      assert.equal(final.outer.offsets.windowY,500);
      assert.ok(final.outer.events.windowScroll>0);
    }finally{await closeTab(tab.targetId);}
  }
  assert.equal(evidence.length,cases.length);
  assert.ok(evidence.every(r=>r.result!=='experiment-error'),'all research scenarios must actually execute');
  passed('native viewport bridge research completed',{results:evidence.map(({label,result})=>({label,result}))});
}
async function investigateAutomationTree(lib,url,localUrl){
  const evidence=[];
  for(const [label,address] of [['online',url+'#page=2'],['local',localUrl+'#page=2']]){
    const row={label,samples:[]},tab=await openPdf(address);
    try{
      await visiblePage(label+' initial page',2);
      await chrome.send('Page.bringToFront',{},tab.sessionId);
      const read=()=>evaluate(lib.sessionId,'('+readAutomationPage.toString()+')('+JSON.stringify(address)+')');
      let previous=2;
      for(const targetPage of [2,5,3]){
        const actual=targetPage===previous?previous:await scrollNativePage({
          readPage:async()=>(await viewer())?.page,expected:previous,targetPage,
          scroll:async(direction,notches)=>{
            const windows=execFileSync('xdotool',['search','--onlyvisible','--class','google-chrome'],{encoding:'utf8'}).trim().split(/\s+/);
            execFileSync('xdotool',['windowfocus','--sync',windows.at(-1),'mousemove','--window',windows.at(-1),'650','450','click','--repeat',String(notches),'--delay','100',direction>0?'5':'4']);
          }
        });
        let sample=await read();
        // A newly enabled tree may be a placeholder while the native viewer
        // builds its accessibility nodes. Poll only the same normal API.
        if(sample.available&&!sample.error&&!sample.controls.length){
          for(let i=0;i<4;i++){await sleep(500);sample=await read();if(sample.error||sample.controls.length)break;}
        }
        row.samples.push({expected:actual,...sample});
        if(!sample.available)break; // The namespace is absent, not an unsuccessful page read.
        previous=actual;
      }
      row.result=classifyAutomationSamples(row.samples);
    }catch(error){row.result='experiment-error';row.error=error.message;}
    finally{await closeTab(tab.targetId);await wait(async()=>!(await viewer()),'automation probe viewer closed');}
    evidence.push(row);
    console.log('AUTOMATION_PAGE_PROBE',JSON.stringify(row));
  }
  report.automationPageProbe=evidence;
  assert.ok(evidence.every(hasCompleteAutomationEvidence),'all automation scenarios must execute');
  passed('native tab automation research completed',{results:evidence.map(({label,result})=>({label,result}))});
}
async function openPdf(url){
  const tab=await newTab(url);await chrome.send('Target.activateTarget',{targetId:tab.targetId});
  return tab;
}
async function command(lib,type,fields={}){
  const result=await evaluate(lib.sessionId,'chrome.runtime.sendMessage('+JSON.stringify({namespace:'weblibrary',type,...fields})+')');
  assert.equal(result?.ok,true,result?.error||type);return result;
}
const getBooks=lib=>evaluate(lib.sessionId,'import(chrome.runtime.getURL("src/record-store.mjs")).then(({createRecordStore})=>createRecordStore(chrome.storage.local).list()).then(s=>s.books)');
const findBook=async(lib,id)=>(await getBooks(lib)).find(b=>b.id===id);
async function openLibrary(id){
  const lib=await newTab('chrome-extension://'+id+'/src/library.html');
  await wait(()=>evaluate(lib.sessionId,'document.querySelector("#category-filter .category-trigger")!==null'),'Orna library initialized');
  return lib;
}
async function grantVisualAccess(id,lib){
  const automatic=await evaluate(lib.sessionId,'chrome.runtime.getManifest().optional_host_permissions.includes("<all_urls>")');
  const query=automatic?{origins:['<all_urls>']}:{permissions:['activeTab']};
  const granted=()=>evaluate(lib.sessionId,'chrome.permissions.contains('+JSON.stringify(query)+')');
  if(await granted())return automatic;
  const welcome=await newTab('chrome-extension://'+id+'/src/welcome.html');
  const selector=automatic?'#welcome-access':'#welcome-visual';
  await wait(()=>evaluate(welcome.sessionId,'(()=>{const b=document.querySelector('+JSON.stringify(selector)+');return b&&!b.disabled&&!b.closest(".welcome-row").hidden})()'),'Chrome tracking authorization');
  await chrome.send('Page.bringToFront',{},welcome.sessionId);
  const windows=execFileSync('xdotool',['search','--onlyvisible','--class','google-chrome'],{encoding:'utf8'}).trim().split(/\s+/);
  execFileSync('xdotool',['windowfocus','--sync',windows.at(-1)]);
  const request=()=>chrome.send('Runtime.evaluate',{expression:'document.querySelector('+JSON.stringify(selector)+').click()',userGesture:true},welcome.sessionId);
  if(automatic){
    await confirmOptionalAccess({
      granted,request,
      pending:()=>evaluate(welcome.sessionId,'document.querySelector('+JSON.stringify(selector)+').disabled'),
      confirm:async attempt=>{
        // Default focus is Cancel. Move to the enabled Allow button and
        // activate the focused control instead of the default Return action.
        execFileSync('xdotool',['key','--clearmodifiers',attempt%2?'shift+Tab':'Tab','space']);
      }
    });
  }else{
    await request();
    await wait(granted,'legacy tracking permission granted by welcome action');
  }
  await closeTab(welcome.targetId);
  return automatic;
}
async function enableVisualTracking(id,lib,tab,book,expected,targetPage){
  const automatic=await grantVisualAccess(id,lib);
  await chrome.send('Page.bringToFront',{},tab.sessionId);
  const windows=execFileSync('xdotool',['search','--onlyvisible','--class','google-chrome'],{encoding:'utf8'}).trim().split(/\s+/);
  execFileSync('xdotool',['windowfocus','--sync',windows.at(-1)]);
  if(!automatic){
  // This real action invocation grants activeTab. No test API grants it.
  execFileSync('xdotool',['key','--clearmodifiers','ctrl+shift+y']);
  const popup=await wait(async()=>(await targets()).find(t=>t.url==='chrome-extension://'+id+'/src/popup.html'),'real Orna action popup');
  const sid=await attach(popup.targetId);
  await wait(()=>evaluate(sid,'(()=>{const b=document.querySelector("#chrome-visual-progress");return b&&!b.hidden&&!b.disabled})()'),'visual opt-in button');
  await evaluate(sid,`(()=>{
    window.__visualErrors=[];
    window.addEventListener('error',e=>window.__visualErrors.push(e.message));
    window.addEventListener('unhandledrejection',e=>window.__visualErrors.push(String(e.reason)));
    document.querySelector("#chrome-visual-progress").click();
  })()`);
  // Registration must finish while the action popup is open, but the
  // native reader is only sampled when the browser itself has focus.
  try{
    await wait(()=>evaluate(lib.sessionId,'chrome.storage.session.get("chromeVisualProgressSessions").then(s=>Object.values(s.chromeVisualProgressSessions||{}).some(e=>e.bookId==='+JSON.stringify(book.id)+'))'),'visual opt-in registration',15000);
  }catch(error){
    console.log('VISUAL_REGISTRATION',JSON.stringify({
      expectedBook:book.id,
      popup:await evaluate(sid,`(async()=>({status:document.querySelector('#add-status')?.textContent,button:document.querySelector('#chrome-visual-progress')?.textContent,errors:window.__visualErrors,active:(await chrome.tabs.query({active:true,currentWindow:true})).map(t=>({id:t.id,status:t.status,active:t.active}))}))()`).catch(e=>({error:e.message})),
      sessions:await evaluate(lib.sessionId,'chrome.storage.session.get("chromeVisualProgressSessions").then(s=>Object.values(s.chromeVisualProgressSessions||{}).map(e=>({bookId:e.bookId,observation:e.observation})))'),
      books:(await getBooks(lib)).map(b=>({id:b.id}))
    }));
    throw error;
  }
  execFileSync('xdotool',['key','Escape']);
  }
  await chrome.send('Page.bringToFront',{},tab.sessionId);
  execFileSync('xdotool',['windowfocus','--sync',windows.at(-1)]);
  execFileSync('xdotool',['mousemove','--window',windows.at(-1),'640','440','mousemove','--window',windows.at(-1),'650','450']);
  console.log('VISUAL_FOCUS',JSON.stringify(await evaluate(lib.sessionId,'(async()=>({focused:(await chrome.windows.getLastFocused()).focused,idle:await chrome.idle.queryState(60)}))()')));
  // Measure the production capture function with actual browser permission.
  const capture=()=>evaluate(lib.sessionId,`(async()=>{
    const {captureChromePage}=await import(chrome.runtime.getURL('src/browser/chrome-visual-progress.mjs'));
    const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
    return captureChromePage(chrome,tab);
  })()`);
  let metrics,error;
  try{metrics=await waitForRecognizedPage(capture,expected);}catch(e){error=e;}
  if(error){
    // Test fixture only: log thresholded toolbar control glyphs, not the
    // document contents. This identifies layout and rasterization differences.
    await sleep(600);
    const diagnostic=await evaluate(lib.sessionId,`(async()=>{
      const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
      const bitmap=await createImageBitmap(await (await fetch(await chrome.tabs.captureVisibleTab(tab.windowId,{format:'png'}))).blob());
      try{
        const canvas=new OffscreenCanvas(bitmap.width,64),ctx=canvas.getContext('2d');
        ctx.drawImage(bitmap,0,0);
        const data=ctx.getImageData(0,0,canvas.width,64).data,w=canvas.width;
        const px=(x,y)=>data[(y*w+x)*4];
        const runs=(l,r,f)=>{const out=[];let a=-1;for(let x=l;x<=r;x++){if(x<r&&f(x)){if(a<0)a=x;}else if(a>=0){out.push([a,x]);a=-1;}}return out;};
        const bg=px(0,19);
        const fields=runs(100,w-100,x=>px(x,19)<bg-15&&px(x,36)<bg-15).filter(([a,b])=>b-a>=15&&b-a<=90);
        const ink=x=>{for(let y=20;y<36;y++)if(px(x,y)>=120)return true;return false;};
        const glyphs=fields.map(([l,r])=>({field:[l,r],glyphs:runs(l,Math.min(w,r+95),ink).map(([a,b])=>{
          const mask=Array.from({length:16},(_,y)=>Array.from({length:b-a},(_,x)=>px(a+x,y+20)>=120?'1':'0').join(''));
          while(mask.length&&!mask[0].includes('1'))mask.shift();
          while(mask.length&&!mask.at(-1).includes('1'))mask.pop();
          return {x:a,mask};
        })}));
        return {width:w,bg,right: px(w-1,19),glyphs};
      }finally{bitmap.close();}
    })()`);
    console.log('VISUAL_GLYPH_DIAGNOSTIC',JSON.stringify(diagnostic));
  }
  if(error)throw error;
  assert.equal(metrics.page?.page,expected);
  passed('Chrome visual capture benchmark',metrics);
  await wait(()=>evaluate(lib.sessionId,'chrome.storage.session.get("chromeVisualProgressSessions").then(s=>Object.values(s.chromeVisualProgressSessions||{}).some(e=>e.bookId==='+JSON.stringify(book.id)+'&&e.observation?.page==='+expected+'))'),'visual capture baseline',45000);
  if(automatic)passed('Chrome automatic capture without invoking Orna action',{page:expected});
  assert.equal((await findBook(lib,book.id)).progress.page,expected);
  const turned=await scrollNativePage({
    readPage:async()=>(await viewer())?.page,
    expected,targetPage,
    scroll:async(direction,notches)=>{
      execFileSync('xdotool',['mousemove','--window',windows.at(-1),'650','450','click','--repeat',String(notches),'--delay','100',direction>0?'5':'4']);
    }
  });
  assert.equal(await evaluate(lib.sessionId,'chrome.idle.queryState(60)'),'active','native wheel must reset browser idle state');
  try{
    await wait(async()=>(await findBook(lib,book.id)).progress?.page===turned,'reading alarm saves changed native page',45000);
  }catch(error){
    console.log('VISUAL_SCROLL_DIAGNOSTIC',JSON.stringify({
      expected:turned,viewer:(await viewer())?.page,stored:(await findBook(lib,book.id))?.progress,
      state:await evaluate(lib.sessionId,`(async()=>({focused:(await chrome.windows.getLastFocused()).focused,idle:await chrome.idle.queryState(60),alarm:await chrome.alarms.get("reading-tick"),observations:Object.values((await chrome.storage.session.get("chromeVisualProgressSessions")).chromeVisualProgressSessions||{}).map(e=>({bookId:e.bookId,observation:e.observation}))}))()`),
      recognized:(await capture().catch(()=>null))?.page
    }));
    throw error;
  }
  passed('Chrome actual scroll updates shared Orna record without another gesture',{initial:expected,page:turned});
  await closeTab(tab.targetId);
  await wait(async()=>!(await viewer()),'visual viewer closed');
  await wait(()=>evaluate(lib.sessionId,'chrome.storage.session.get("chromeVisualProgressSessions").then(s=>!Object.values(s.chromeVisualProgressSessions||{}).some(e=>e.bookId==='+JSON.stringify(book.id)+'))'),'closed tab observation removed');
  return turned;
}
async function installFromManager(id){
  const settings=await newTab('chrome://extensions/');
  await wait(()=>evaluate(settings.sessionId,'typeof chrome.developerPrivate?.updateProfileConfiguration==="function"'),'Chrome extension settings');
  await evaluate(settings.sessionId,'chrome.developerPrivate.updateProfileConfiguration({inDeveloperMode:true})');
  await wait(()=>evaluate(settings.sessionId,'chrome.developerPrivate.getProfileConfiguration().then(c=>c.inDeveloperMode===true)'),'developer mode enabled');
  await chrome.send('Target.activateTarget',{targetId:settings.targetId});
  // Substitute only the OS folder selection, not Chrome's installer.
  const chosen=await chrome.send('Runtime.evaluate',{expression:'chrome.developerPrivate.loadUnpacked({failQuietly:true,populateError:true})',awaitPromise:true,returnByValue:true,userGesture:true},settings.sessionId,30000);
  assert.ok(!chosen.exceptionDetails,JSON.stringify(chosen.exceptionDetails));
  assert.ok(!chosen.result.value,JSON.stringify(chosen.result.value));
  report.folderChooser=await readFile(chooserReceipt,'utf8');
  const registered=await wait(()=>evaluate(settings.sessionId,'chrome.developerPrivate.getExtensionsInfo({includeDisabled:true,includeTerminated:true}).then(xs=>xs.find(x=>x.id==='+JSON.stringify(id)+'&&x.state==="ENABLED"))'),'persistent unpacked registration');
  report.installRegistration={state:registered.state,location:registered.location};
  await closeTab(settings.targetId);
}
async function grantFiles(id){
  const settings=await newTab('chrome://extensions/?id='+id);
  await wait(()=>evaluate(settings.sessionId,'typeof chrome.developerPrivate?.updateExtensionConfiguration==="function"'),'Chrome extension settings');
  await evaluate(settings.sessionId,'chrome.developerPrivate.updateExtensionConfiguration('+JSON.stringify({extensionId:id,fileAccess:true})+')');
  await closeTab(settings.targetId);
}
try{
  await writeFile(file,bytes);
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const origin='http://127.0.0.1:'+server.address().port,url=origin+'/book.pdf',localUrl=pathToFileURL(file).href;
  if(oldPayload)await cp(oldPayload,payload,{recursive:true});
  execFileSync(process.execPath,['scripts/build-installer-payload.mjs',oldPayload?candidate:payload],{stdio:'inherit'});
  if(visualAcceptance)for(const dir of oldPayload?[payload,candidate]:[payload]){
    const manifestPath=join(dir,'manifest.json');
    const manifest=JSON.parse(await readFile(manifestPath,'utf8'));
    assert.ok(manifest.optional_permissions.includes('activeTab'));
    assert.ok(!manifest.permissions.includes('activeTab'));
    assert.ok(!manifest.host_permissions.includes('<all_urls>'));
    if(!manifest.optional_host_permissions.includes('<all_urls>'))manifest.commands={...manifest.commands,_execute_action:{suggested_key:{default:'Ctrl+Shift+Y'}}};
    prepareManifest?.(manifest);
    await writeFile(manifestPath,JSON.stringify(manifest));
    report.visualAcceptance='automatic current release; legacy action only on historical baseline; production permissions';
  }
  if(automationProbe){
    const manifestPath=join(payload,'manifest.json');
    const manifest=JSON.parse(await readFile(manifestPath,'utf8'));
    manifest.automation=true;
    manifest.host_permissions=['file:///*','http://127.0.0.1/*'];
    await writeFile(manifestPath,JSON.stringify(manifest));
    report.researchPermission='tab-scoped automation manifest; loopback and local files; no desktop access or extension debugger';
  }
  if(viewportProbe){
    const manifestPath=join(payload,'manifest.json');
    const manifest=JSON.parse(await readFile(manifestPath,'utf8'));
    manifest.permissions=[...new Set([...manifest.permissions,'scripting'])];
    manifest.host_permissions=[...new Set([...manifest.host_permissions,'http://127.0.0.1/*'])];
    await writeFile(manifestPath,JSON.stringify(manifest));
    report.researchPermission='ordinary scripting, loopback and local fixture only; no debugger permission';
    if(viewportWorld==='MAIN'){
      await writeFile(join(payload,'research.pdf'),bytes);
      await cp('test/chrome-viewport-probe.mjs',join(payload,'research-viewport-probe.mjs'));
      await writeFile(join(payload,'research-pdf-embed.html'),'<!doctype html><style>html,body{margin:0;width:100%;height:100%;overflow:hidden}</style><script type="module" src="research-pdf-embed.mjs"></script>');
      await writeFile(join(payload,'research-pdf-embed.mjs'),`
import {installViewportProbe,readViewportProbe} from './research-viewport-probe.mjs';
globalThis.researchProbe={installViewportProbe,readViewportProbe};
try{
  const params=new URLSearchParams(location.search);
  let src=chrome.runtime.getURL('research.pdf');
  if(params.get('kind')==='blob'){
    const source=new URL(params.get('source'));
    if(source.hostname!=='127.0.0.1'||source.protocol!=='http:')throw Error('non-fixture source');
    const response=await fetch(source);
    if(!response.ok)throw Error('fixture fetch failed');
    src=URL.createObjectURL(new Blob([await response.arrayBuffer()],{type:'application/pdf'}));
  }
  const embed=document.createElement('embed');
  embed.type='application/pdf';embed.width='100%';embed.height='100%';embed.src=src+'#page=2';
  document.body.append(embed);
  globalThis.researchReady={kind:params.get('kind')};
}catch(error){globalThis.researchReady={error:error.message};}
`);
    }

  }
  if(apiProbe){
    const manifestPath=join(payload,'manifest.json');
    const manifest=JSON.parse(await readFile(manifestPath,'utf8'));
    manifest.permissions=[...new Set([...manifest.permissions,'debugger','scripting','webNavigation','sessions'])];
    // Limit script host access to the loopback fixture and existing file access.
    manifest.host_permissions=[...new Set([...manifest.host_permissions,'http://127.0.0.1/*'])];
    await writeFile(manifestPath,JSON.stringify(manifest));
    report.researchPermission='test-only debugger, scripting, webNavigation, sessions; loopback and local fixture';
  }
  const id=(await readFile('installer/macos/extension-id.txt','utf8')).trim();
  portal=spawn('/usr/bin/python3',['test/chrome-file-chooser-portal.py',payload,chooserReady,chooserReceipt],{stdio:'inherit'});
  await wait(async()=>{
    if(portal.exitCode!==null)throw Error('test portal exited: '+portal.exitCode);
    return (await readFile(chooserReady,'utf8'))==='ready';
  },'isolated file chooser portal ready',5000);
  chrome=launch();
  const version=await chrome.send('Browser.getVersion',{},undefined,45000);report.product=version.product;
  assert.doesNotMatch(version.userAgent,/Edg\//);
  await installFromManager(id);
  const setup=await newTab('chrome-extension://'+id+'/src/welcome.html');
  await wait(()=>evaluate(setup.sessionId,'chrome.storage.local.get("welcomeIntroduced").then(s=>s.welcomeIntroduced===true)'),'fresh setup marker');
  await evaluate(setup.sessionId,'chrome.storage.local.set({welcomeAuthorizationPending:false})');
  await closeTab(setup.targetId);
  let lib=await openLibrary(id);
  assert.equal(await evaluate(lib.sessionId,'typeof chrome.pdfViewerPrivate'),'undefined');
  assert.match(await evaluate(lib.sessionId,'chrome.identity.getRedirectURL("swordlab")'),new RegExp('^https://'+id+'\\.chromiumapp\\.org/'));
  await grantFiles(id);
  await wait(()=>evaluate(lib.sessionId,'chrome.extension.isAllowedFileSchemeAccess()'),'file access');
  if(visualAcceptance)await grantVisualAccess(id,lib);
  if(pageActionProbe){
    await investigatePdfiumActions(origin);
    report.result='passed';
  }else if(automationProbe){
    await investigateAutomationTree(lib,url,localUrl);
    report.result='passed';
  }else if(viewportProbe){
    await investigateViewportBridge(lib,origin,url,localUrl,id);
    report.result='passed';
  }else if(acceptance){
    // Reuse the same installed real browser and visual tracking used by smoke.
    // Generic page operations keep browser orchestration independent of auth.
    const driver={
      id,version:await evaluate(lib.sessionId,'chrome.runtime.getManifest().version'),browser:report.browser,
      async evaluate(fn,arg){
        const {result}=await chrome.send('Runtime.evaluate',{expression:'globalThis'},lib.sessionId);
        try{
          const call=await chrome.send('Runtime.callFunctionOn',{
            objectId:result.objectId,functionDeclaration:'function(arg){return ('+fn.toString()+')(arg)}',
            arguments:arg===undefined?[]:[{value:arg}],awaitPromise:true,returnByValue:true
          },lib.sessionId);
          if(call.exceptionDetails)throw Error('Chrome test page operation failed');
          return call.result.value;
        }finally{await chrome.send('Runtime.releaseObject',{objectId:result.objectId},lib.sessionId).catch(()=>{});}
      },
      async open(url,page){const tab=await openPdf(url);await visiblePage('actual Chrome opened page',page);return tab;},
      async restored(url,page){
        const opened=await wait(async()=>(await targets()).find(t=>t.type==='page'&&t.url===url),'production resume URL');
        await visiblePage('actual Chrome restored page',page);
        return {targetId:opened.targetId,sessionId:await attach(opened.targetId)};
      },
      async restoredArchive(path,page){
        const opened=await wait(async()=>(await targets()).find(t=>{
          if(t.type!=='page')return false;
          try{const u=new URL(t.url);return u.origin+u.pathname===path&&u.searchParams.has('X-Amz-Signature');}catch{return false;}
        }),'signed R2 reader');
        await visiblePage('actual Chrome R2 PDF page',page);
        return {targetId:opened.targetId,sessionId:await attach(opened.targetId),url:opened.url};
      },
      async track(tab,book,from,to){return enableVisualTracking(id,lib,tab,book,from,to);},
      async close(tab){await closeTab(tab.targetId);await wait(async()=>!(await viewer()),'native viewer closed');},
      async upgrade(){
        assert.ok(oldPayload,'real old payload required');
        const worker=await wait(async()=>(await targets()).find(t=>t.type==='service_worker'&&t.url==='chrome-extension://'+id+'/src/background.js'),'old Chrome worker');
        const versions=await replaceUpgradePayload(payload,candidate,join(temp,'old-extension'));
        await evaluate(lib.sessionId,'chrome.alarms.create("orna-installed-update",{when:Date.now()+100})');
        await wait(async()=>!(await targets()).some(t=>t.targetId===worker.targetId),'old Chrome worker reloaded',45000);
        // The extensions manager is an external CI observer, not a product
        // interface. Wait for Chrome to finish registering the enabled build.
        const settings=await newTab('chrome://extensions/?id='+id);
        try{
          await wait(()=>evaluate(settings.sessionId,'typeof chrome.developerPrivate?.getExtensionsInfo==="function"'),'upgrade registration observer ready');
          const read=()=>evaluate(settings.sessionId,'chrome.developerPrivate.getExtensionsInfo({includeDisabled:true,includeTerminated:true}).then(xs=>{const x=xs.find(x=>x.id==='+JSON.stringify(id)+');return x?{version:x.version,state:x.state}:null})');
          report.upgradeRegistration=await waitForUpgradeRegistration(read,versions.to);
          console.log('UPGRADE_REGISTRATION',JSON.stringify(report.upgradeRegistration));
        }finally{await closeTab(settings.targetId);}
        lib=await openLibrary(id);
        assert.equal(await evaluate(lib.sessionId,'chrome.runtime.getManifest().version'),versions.to);
        return versions;
      },
      async restart(){
        await chrome.stop();chrome=launch();
        await chrome.send('Browser.getVersion',{},undefined,45000);
        lib=await openLibrary(id);
        assert.equal(await evaluate(lib.sessionId,'chrome.runtime.id'),id);
      }
    };
    await acceptance(driver,report);
    report.result='passed';
  }else if(crossSmoke){
    const digest=v=>createHash('sha256').update(v).digest('hex');
    const run=process.env.GITHUB_RUN_ID,attempt=process.env.GITHUB_RUN_ATTEMPT;
    assert.match(run||'',/^\d+$/);assert.match(attempt||'',/^\d+$/);
    Object.assign(report,{role:'B',mode:'smoke',run,attempt,commit:process.env.GITHUB_SHA,
      host:digest(hostname()),boot:digest((await readFile('/proc/sys/kernel/random/boot_id','utf8')).trim()),
      version:await evaluate(lib.sessionId,'chrome.runtime.getManifest().version')});
    const sharedUrl='https://mozilla.github.io/pdf.js/web/compressed.tracemonkey-pldi-09.pdf?orna-ci='+run+'-'+attempt;
    const online=(await command(lib,'enroll-link',{url:sharedUrl,title:'Orna acceptance fixture'})).book;
    const tab=await openPdf(sharedUrl+'#page=7');
    await visiblePage('actual Chrome smoke PDF page 7',7);
    const finalPage=await enableVisualTracking(id,lib,tab,online,7,3);
    assert.equal(finalPage,3);
    passed('native online PDF capture',{page:finalPage});
    report.result='passed';
  }else{
  const online=(await command(lib,'enroll-link',{url})).book;
  const local=(await command(lib,'enroll-link',{url:localUrl})).book;
  const web=(await command(lib,'enroll-link',{url:origin+'/article'})).book;
  assert.equal(web.kind,'web');assert.equal(local.type,'local');
  assert.equal((await getBooks(lib)).length,3);
  passed('stable distribution installs; identity API; local/online PDF and webpage enrollment',{id,version:await evaluate(lib.sessionId,'chrome.runtime.getManifest().version')});

  let tab=await openPdf(url+'#page=6');
  assert.equal((await visiblePage('online native #page=6',6)).page,6);
  await observePageApi(lib,url,'online-page6',6);
  // The viewer may report its initial page before the compositor accepts
  // input. Retry genuine wheel input rather than calling private page setters.
  await chrome.send('Page.bringToFront',{},tab.sessionId);
  const turned=await wait(async()=>{
    const v=await viewer();
    if(v&&v.page>6)return v;
    await chrome.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:650,y:450},tab.sessionId);
    await chrome.send('Input.dispatchMouseEvent',{type:'mouseWheel',x:650,y:450,deltaX:0,deltaY:1000},tab.sessionId);
    await sleep(500);
    return false;
  },'native scroll advances page');
  await observePageApi(lib,url,'online-after-scroll',turned.page);
  const tabState=await evaluate(lib.sessionId,'chrome.tabs.query({}).then(ts=>ts.find(t=>t.url?.startsWith('+JSON.stringify(url)+')))');
  assert.ok(tabState);assert.equal(tabState.url,url+'#page=6','tabs URL does not report scrolling');
  const capture=await command(lib,'refresh-native-progress');
  assert.equal(capture.sampled,false);assert.equal((await findBook(lib,online.id)).progress,undefined);
  passed('native viewer page and extension-visible tab URL differ after scroll',{nativePage:turned.page,tabUrlFragment:'#page=6',privateApi:'unavailable'});
  await closeTab(tab.targetId);
  await wait(async()=>!(await viewer()),'old native viewer closed');
  await observeSessionRestore(lib,url+'#page=6',turned.page);
  tab=await openPdf(url);
  const reopened=await visiblePage('online reopen without fragment');
  passed('native same-URL reopen observation',{previous:turned.page,reopened:reopened.page});
  let sessionPage;
  if(apiProbe){
    await chrome.send('Page.bringToFront',{},tab.sessionId);
    sessionPage=await wait(async()=>{
      const v=await viewer();
      if(v&&v.page>1)return v.page;
      await chrome.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:650,y:450},tab.sessionId);
      await chrome.send('Input.dispatchMouseEvent',{type:'mouseWheel',x:650,y:450,deltaX:0,deltaY:1000},tab.sessionId);
      await sleep(500);return false;
    },'native scroll without initial fragment');
    await observePageApi(lib,url,'online-no-fragment-after-scroll',sessionPage);
  }
  await closeTab(tab.targetId);
  await wait(async()=>!(await viewer()),'online viewer closed');
  if(apiProbe)await observeSessionRestore(lib,url,sessionPage);

  tab=await openPdf(localUrl+'#page=4');
  await visiblePage('local native #page=4',4);
  await observePageApi(lib,localUrl,'local-page4',4);
  await closeTab(tab.targetId);await wait(async()=>!(await viewer()),'local viewer closed');
  passed('local and online #page=N restore actual native page');

  const snapshot=(await command(lib,'export-backup')).backup;
  snapshot.records.find(b=>b.id===online.id).progress={version:2,page:7,updatedAt:Date.now()};
  await command(lib,'import-backup',{backup:snapshot});
  await command(lib,'open-record',{bookId:online.id});
  await visiblePage('Orna Continue reading restores imported page',7);
  const opened=await wait(async()=>(await targets()).find(t=>t.type==='page'&&t.url===url+'#page=7'),'restored tab');
  await closeTab(opened.targetId);await wait(async()=>!(await viewer()),'restored viewer closed');
  assert.equal((await findBook(lib,online.id)).progress.page,7);
  passed('imported progress restored by Orna and preserved without native capture');

  await chrome.stop();chrome=undefined;
  // Inspect only names in the disposable profile, never real user files.
  const names=await readdir(join(profile,'Default'),{recursive:true});
  report.pdfNamedPaths=names.filter(n=>/pdf|view.recovery/i.test(n)).slice(0,100);
  chrome=launch();await chrome.send('Browser.getVersion',{},undefined,45000);
  // Do not reinstall on restart: verify the existing registration first.
  const manager=await newTab('chrome://extensions/');
  await wait(()=>evaluate(manager.sessionId,'typeof chrome.developerPrivate?.getExtensionsInfo==="function"'),'extension manager after restart');
  const registration=await wait(()=>evaluate(manager.sessionId,'chrome.developerPrivate.getExtensionsInfo({includeDisabled:true,includeTerminated:true}).then(xs=>xs.find(x=>x.id==='+JSON.stringify(id)+')||null)'),'persistently installed extension after restart');
  report.restartRegistration=registration?{state:registration.state,disableReasons:registration.disableReasons,location:registration.location}:null;
  assert.equal(registration?.state,'ENABLED',JSON.stringify(report.restartRegistration));
  await closeTab(manager.targetId);
  lib=await openLibrary(id);
  assert.equal((await getBooks(lib)).length,3);
  assert.equal((await findBook(lib,online.id)).progress.page,7);
  tab=await openPdf(url);
  const restarted=await visiblePage('native reopen after restart without fragment');
  passed('browser restart preserves Orna records and stored page',{nativePageWithoutFragment:restarted.page});
  await closeTab(tab.targetId);
  if(visualAcceptance){
    await wait(async()=>!(await viewer()),'old viewer closed');
    tab=await openPdf(localUrl+'#page=4');
    await visiblePage('local visual start',4);
    await enableVisualTracking(id,lib,tab,local,4);
    tab=await openPdf(url+'#page=7');
    await visiblePage('online visual start',7);
    await enableVisualTracking(id,lib,tab,online,7);
  }
  report.result='passed';
  }
} catch(error){
  report.error=error.stack||String(error);throw error;
} finally{
  await chrome?.stop().catch(()=>{});portal?.kill();server.closeAllConnections();await new Promise(r=>server.close(r));
  if(process.env.ORNA_CHROME_REPORT)await writeFile(process.env.ORNA_CHROME_REPORT,JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify(report,null,2));
  await rm(temp,{recursive:true,force:true});
}

}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await runChromeNative();
