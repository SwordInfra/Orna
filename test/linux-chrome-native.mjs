import {installReaderProbe} from './reader-probe.mjs';
import {scrollReaderPage} from './chrome-acceptance-wait.mjs';
import {fixturePdf} from './native-pdf-fixture.mjs';
import {activateUnpackedUpgrade} from './upgrade-retention-evidence.mjs';
// Real Google Chrome stable, using a disposable profile and the packaged
// Reader with the test-only observation module. CDP is test instrumentation, never a product API.
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createServer} from 'node:http';
import {setTimeout as sleep} from 'node:timers/promises';

export async function runChromeReader({acceptance,prepareManifest,extensionIdentity}={}){
const wheelAcceptance=process.env.ORNA_CHROME_WHEEL_ACCEPTANCE==='1';
const executable=process.env.ORNA_CHROME_EXECUTABLE||'/usr/bin/google-chrome-stable';
const temp=await mkdtemp(join(tmpdir(),'orna-chrome-reader-'));
const profile=join(temp,'profile'),payload=join(temp,'extension');
const report={browser:execFileSync(executable,['--version'],{encoding:'utf8'}).trim(),scope:'Google Chrome stable / isolated Linux profile / local PDF fixtures / real Orna distribution',cases:[],result:'failed'};
assert.match(report.browser,/^Google Chrome /);
const passed=(name,details={})=>{report.cases.push({name,...details});console.log('PASS',name,JSON.stringify(details));};
const bytes=fixturePdf(),file=join(temp,'local.pdf');
const server=createServer((req,res)=>{
  if(req.url==='/book.pdf'){res.writeHead(200,{'content-type':'application/pdf','content-length':bytes.length,'cache-control':'no-store'});return res.end(bytes);}
  res.writeHead(200,{'content-type':'text/html'});res.end('<title>Orna web fixture</title>');
});
let chrome,portal,lib;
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
async function viewer(){
  const state=await evaluate(lib.sessionId,'chrome.runtime.sendMessage({namespace:"orna-test-reader"}).catch(()=>null)');
  return state?.ready&&state.rendered&&state.tracked?state:null;
}
async function visiblePage(label,expected){
  return wait(async()=>{const v=await viewer();return v&&(expected===undefined||v.page===expected)&&v;},label);
}
async function openPdf(url){
  const tab=await newTab(url);await chrome.send('Target.activateTarget',{targetId:tab.targetId});
  return tab;
}
async function command(lib,type,fields={}){
  const result=await evaluate(lib.sessionId,'import(chrome.runtime.getURL("src/_test-library-access.mjs")).then(m=>m.send('+JSON.stringify({namespace:'weblibrary',type,...fields})+'))');
  assert.equal(result?.ok,true,result?.error||type);return result;
}
const getBooks=lib=>evaluate(lib.sessionId,'import(chrome.runtime.getURL("src/_test-library-access.mjs")).then(m=>m.records()).then(store=>store.list()).then(s=>s.books)');
const findBook=async(lib,id)=>(await getBooks(lib)).find(b=>b.id===id);
async function openLibrary(id){
  const lib=await newTab('chrome-extension://'+id+'/src/library.html');
  await wait(()=>evaluate(lib.sessionId,'document.querySelector("#category-filter .category-trigger")!==null'),'Orna library initialized');
  return lib;
}
async function trackProgress(tab,book,expected,targetPage){
  await chrome.send('Page.bringToFront',{},tab.sessionId);
  await visiblePage('Orna Reader starting page',expected);
  await wait(async()=>(await findBook(lib,book.id)).progress?.page===expected,'Reader starting page persisted');
  const window=execFileSync('xdotool',['search','--onlyvisible','--class','google-chrome'],{encoding:'utf8'}).trim().split(/\s+/).at(-1);
  execFileSync('xdotool',['windowfocus','--sync',window]);
  const turned=await scrollReaderPage({
    readPage:async()=>(await viewer())?.page,expected,targetPage,
    scroll:async(direction,notches)=>{
      execFileSync('xdotool',['mousemove','--window',window,'650','450','click','--repeat',String(notches),'--delay','100',direction>0?'5':'4']);
    }
  });
  assert.equal(await evaluate(lib.sessionId,'chrome.idle.queryState(60)'),'active','wheel must reset browser idle state');
  await wait(async()=>(await findBook(lib,book.id)).progress?.page===turned,'Reader scroll persisted');
  passed('Chrome actual scroll updates shared Orna record without another gesture',{initial:expected,page:turned,viewer:'Orna Reader'});
  await closeTab(tab.targetId);
  await wait(async()=>!(await viewer()),'Reader closed');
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
  execFileSync(process.execPath,['scripts/build-extension-payload.mjs',payload,'--upgrade-fixture'],{stdio:'inherit'});
  await installReaderProbe(payload);
  const manifestPath=join(payload,'manifest.json');
  const manifest=JSON.parse(await readFile(manifestPath,'utf8'));
  assert.equal(manifest.optional_permissions,undefined);
  assert.deepEqual(manifest.optional_host_permissions,['http://*/*','https://*/*']);
  assert.ok(!manifest.host_permissions.includes('<all_urls>'));
  assert.equal(manifest.mime_types_handler?.['application/pdf']?.can_embed,false);
  if(extensionIdentity)manifest.key=extensionIdentity.key;
  prepareManifest?.(manifest);
  await writeFile(manifestPath,JSON.stringify(manifest));
  const id=extensionIdentity?.id??(await readFile('test/fixtures/upgrade/extension-id.txt','utf8')).trim();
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
  lib=await openLibrary(id);
  assert.equal(await evaluate(lib.sessionId,'typeof chrome.pdfViewerPrivate'),'undefined');
  assert.match(await evaluate(lib.sessionId,'chrome.identity.getRedirectURL("swordlab")'),new RegExp('^https://'+id+'\\.chromiumapp\\.org/'));
  await grantFiles(id);
  await wait(()=>evaluate(lib.sessionId,'chrome.extension.isAllowedFileSchemeAccess()'),'file access');
  const grants=await evaluate(lib.sessionId,'chrome.permissions.getAll()');
  assert.ok(!grants.origins.includes('<all_urls>'));
  assert.deepEqual([...grants.permissions].sort(),[...manifest.permissions].sort());
  if(acceptance){
    // Reuse the same installed real browser and progress tracking used by smoke.
    // Generic page operations keep browser orchestration independent of auth.
    const driver={
      id,version:await evaluate(lib.sessionId,'chrome.runtime.getManifest().version'),browser:report.browser,
      async evaluate(fn,arg,sessionId=lib.sessionId){
        const {result}=await chrome.send('Runtime.evaluate',{expression:'globalThis'},sessionId);
        try{
          const call=await chrome.send('Runtime.callFunctionOn',{
            objectId:result.objectId,functionDeclaration:'function(arg){return ('+fn.toString()+')(arg)}',
            arguments:arg===undefined?[]:[{value:arg}],awaitPromise:true,returnByValue:true
          },sessionId);
          if(call.exceptionDetails)throw Error('Chrome test page operation failed');
          return call.result.value;
        }finally{await chrome.send('Runtime.releaseObject',{objectId:result.objectId},sessionId).catch(()=>{});}
      },
      async setCredential(credential){
        // The library intentionally reloads on identity change. Perform the
        // test login in a separate document, then open the active library.
        const control=await newTab('chrome-extension://'+id+'/src/privacy.html');
        try{
          await wait(()=>evaluate(control.sessionId,'document.readyState==="complete"'),'credential control ready');
          await closeTab(lib.targetId);
          await evaluate(control.sessionId,'chrome.storage.local.set('+JSON.stringify({swordlabAccountCredential:credential})+')');
          lib=await openLibrary(id);
        }finally{await closeTab(control.targetId);}
      },
      async open(url,page){const tab=await openPdf(url);await visiblePage('actual Chrome opened page',page);return tab;},
      async restored(url,page){
        const opened=await wait(async()=>(await targets()).find(t=>t.type==='page'&&t.url===url),'production resume URL');
        await visiblePage('actual Chrome restored page',page);
        return {targetId:opened.targetId,sessionId:await attach(opened.targetId)};
      },
      async track(tab,book,from,to){return trackProgress(tab,book,from,to);},
      async close(tab){await closeTab(tab.targetId);await wait(async()=>!(await viewer()),'Reader closed');},
      async upgrade(){
        const manager=await newTab('chrome://extensions/');
        try{
          await wait(()=>evaluate(manager.sessionId,'typeof chrome.developerPrivate?.getExtensionsInfo==="function"'),'Chrome extension registry');
          const version=await activateUnpackedUpgrade({payload,lib:driver,wait,
            manager:{evaluate:(fn,arg)=>driver.evaluate(fn,arg,manager.sessionId)}
          });
          lib=await openLibrary(id);
          assert.equal(await evaluate(lib.sessionId,'chrome.runtime.getManifest().version'),version);
          return version;
        }finally{await closeTab(manager.targetId).catch(()=>{});}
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
  }else{
  const online=(await command(lib,'enroll-link',{url})).book;
  const local=(await command(lib,'enroll-link',{url:localUrl})).book;
  const web=(await command(lib,'enroll-link',{url:origin+'/article'})).book;
  assert.equal(web.kind,'web');assert.equal(local.type,'local');
  assert.equal((await getBooks(lib)).length,3);
  passed('stable distribution installs; identity API; local/online PDF and webpage enrollment',{id,version:await evaluate(lib.sessionId,'chrome.runtime.getManifest().version')});

  let tab=await openPdf(url+'#page=6');
  assert.equal((await visiblePage('online #page=6',6)).page,6);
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
  },'scroll advances page');
  const tabState=await evaluate(lib.sessionId,'chrome.tabs.query({}).then(ts=>ts.find(t=>t.url?.startsWith('+JSON.stringify(url)+')))');
  assert.ok(tabState);assert.equal(tabState.url,url+'#page=6','tabs URL does not report scrolling');
  await wait(async()=>(await findBook(lib,online.id)).progress?.page===turned.page,'actual scroll persisted');
  passed('viewer page and extension-visible tab URL differ after scroll',{page:turned.page,tabUrlFragment:'#page=6',privateApi:'unavailable'});
  await closeTab(tab.targetId);
  await wait(async()=>!(await viewer()),'old viewer closed');
  tab=await openPdf(url);
  const reopened=await visiblePage('online reopen without fragment');
  assert.equal(reopened.page,turned.page);
  passed('same-URL reopen observation',{previous:turned.page,reopened:reopened.page});
  await closeTab(tab.targetId);
  await wait(async()=>!(await viewer()),'online viewer closed');

  tab=await openPdf(localUrl+'#page=4');
  await visiblePage('local #page=4',4);
  await wait(async()=>(await findBook(lib,local.id)).progress?.page===4,'local Reader progress');
  await closeTab(tab.targetId);await wait(async()=>!(await viewer()),'local viewer closed');
  passed('local and online #page=N restore actual page');

  // Establish page seven through a real document navigation, then require
  // Orna's Continue action to restore it without a synthetic URL fragment.
  tab=await openPdf(url+'#page=7');
  await visiblePage('explicit Reader destination',7);
  await wait(async()=>(await findBook(lib,online.id)).progress?.page===7,'Reader page seven persisted');
  await closeTab(tab.targetId);await wait(async()=>!(await viewer()),'Reader closed');
  await command(lib,'open-record',{bookId:online.id});
  await visiblePage('Orna Continue reading restores saved page',7);
  const opened=await wait(async()=>(await targets()).find(t=>t.type==='page'&&t.url===url),'restored original URL');
  await closeTab(opened.targetId);await wait(async()=>!(await viewer()),'restored viewer closed');
  assert.equal((await findBook(lib,online.id)).progress.page,7);
  passed('Orna Reader restores saved progress at original URL');

  await chrome.stop();chrome=undefined;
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
  const restarted=await visiblePage('Reader reopen after restart without fragment',7);
  passed('browser restart preserves Orna records and stored page',{readerPageWithoutFragment:restarted.page});
  await closeTab(tab.targetId);
  if(wheelAcceptance){
    await wait(async()=>!(await viewer()),'old viewer closed');
    tab=await openPdf(localUrl+'#page=4');
    await visiblePage('local Reader start',4);
    await trackProgress(tab,local,4);
    tab=await openPdf(url+'#page=7');
    await visiblePage('online Reader start',7);
    await trackProgress(tab,online,7);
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
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await runChromeReader();
