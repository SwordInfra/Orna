// Real Google Chrome stable, using a disposable profile and the exact direct
// distribution payload. CDP is test instrumentation, never a product API.
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm,readdir,copyFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createServer} from 'node:http';
import {setTimeout as sleep} from 'node:timers/promises';

const captureProbe=process.env.ORNA_CHROME_CAPTURE_PROBE==='1';
const activeTabProbe=process.env.ORNA_CHROME_ACTIVE_TAB_PROBE==='1';
const executable=process.env.ORNA_CHROME_EXECUTABLE||'/usr/bin/google-chrome-stable';
const temp=await mkdtemp(join(tmpdir(),'orna-chrome-native-'));
const profile=join(temp,'profile'),payload=join(temp,'extension');
const report={browser:execFileSync(executable,['--version'],{encoding:'utf8'}).trim(),scope:'Google Chrome stable / isolated Linux profile / local PDF fixtures / real Orna distribution',cases:[],result:'failed'};
assert.match(report.browser,/^Google Chrome /);
const passed=(name,details={})=>{report.cases.push({name,...details});console.log('PASS',name,JSON.stringify(details));};
function pdf(){
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],kids=[];
  for(let n=1;n<=12;n++){
    const page=objects.length+1;kids.push(page+' 0 R');
    const stream='BT /F1 28 Tf 80 700 Td (Orna test page '+n+') Tj ET';
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents '+(page+1)+' 0 R >>','<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream');
  }
  objects[1]='<< /Type /Pages /Count 12 /Kids ['+kids.join(' ')+'] >>';
  let content='%PDF-1.4\n';const offsets=[];
  for(const [i,o] of objects.entries()){offsets.push(content.length);content+=(i+1)+' 0 obj\n'+o+'\nendobj\n';}
  const pos=content.length;
  content+='xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n'+offsets.map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+pos+'\n%%EOF\n';
  return Buffer.from(content);
}
const bytes=pdf(),file=join(temp,'local.pdf');
const server=createServer((req,res)=>{
  if(req.url==='/book.pdf'){res.writeHead(200,{'content-type':'application/pdf','content-length':bytes.length,'cache-control':'no-store'});return res.end(bytes);}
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
// Research only: real extension capture, with synthetic fixture PDFs.
// The broader host permission is added only to the disposable test payload.
// Do not ship it or retain full screenshots.
async function observeCapture(lib,url,label,expected){
  if(!captureProbe&&!activeTabProbe)return;
  const sample={label,expected,result:'unverified'};
  if(activeTabProbe){
    // Invoke the actual browser action via a test-only keyboard shortcut.
    // No permission or user-activation state is forged through CDP.
    const windows=execFileSync('xdotool',['search','--onlyvisible','--class','google-chrome'],{encoding:'utf8'}).trim().split(/\s+/);
    const window=windows.at(-1);
    execFileSync('xdotool',['windowfocus','--sync',window]);
    execFileSync('xdotool',['key','--clearmodifiers','ctrl+shift+y']);
    await sleep(500);
    execFileSync('xdotool',['key','Escape']);
    await sleep(300);
  }
  try{
    const capture=await evaluate(lib.sessionId,`(async()=>{
      const url=${JSON.stringify(url)};
      const matches=t=>t?.url?.split('#')[0]===url.split('#')[0];
      const [before]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
      if(!matches(before))throw Error('PDF is not the active tab');
      const data=await chrome.tabs.captureVisibleTab(before.windowId,{format:'png'});
      const [after]=await chrome.tabs.query({active:true,windowId:before.windowId});
      if(after?.id!==before.id||after.url!==before.url)throw Error('active PDF changed');
      const bitmap=await createImageBitmap(await (await fetch(data)).blob());
      const canvas=new OffscreenCanvas(bitmap.width,Math.min(64,bitmap.height));
      canvas.getContext('2d').drawImage(bitmap,0,0);bitmap.close();
      const {recognizeToolbarPage}=await import(chrome.runtime.getURL('test-only-toolbar-page.mjs'));
      const recognition=recognizeToolbarPage(canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height));
      const bytes=new Uint8Array(await (await canvas.convertToBlob({type:'image/png'})).arrayBuffer());
      return {width:canvas.width,height:canvas.height,recognition,base64:btoa(String.fromCharCode(...bytes))};
    })()`);
    sample.width=capture.width;sample.height=capture.height;
    const path=process.env.ORNA_CHROME_REPORT;
    if(path)await writeFile(path.replace(/\.json$/,'-'+label+'.png'),Buffer.from(capture.base64,'base64'));
    sample.recognition=capture.recognition;
    sample.result=capture.recognition.page===expected?'recognized':'recognition-unverified';
  }catch(error){sample.error=error.message;}
  (report.captureProbe??=[]).push(sample);
  console.log('CAPTURE_PROBE',JSON.stringify(sample));
}
async function openPdf(url){
  const tab=await newTab(url);await chrome.send('Target.activateTarget',{targetId:tab.targetId});
  return tab;
}
async function command(lib,type,fields={}){
  const result=await evaluate(lib.sessionId,'chrome.runtime.sendMessage('+JSON.stringify({namespace:'weblibrary',type,...fields})+')');
  assert.equal(result?.ok,true,result?.error||type);return result;
}
const getBooks=lib=>evaluate(lib.sessionId,'chrome.storage.local.get("books").then(s=>s.books||[])');
const findBook=async(lib,id)=>(await getBooks(lib)).find(b=>b.id===id);
async function openLibrary(id){
  const lib=await newTab('chrome-extension://'+id+'/src/library.html');
  await wait(()=>evaluate(lib.sessionId,'document.querySelector("#category-filter .category-trigger")!==null'),'Orna library initialized');
  return lib;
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
  execFileSync(process.execPath,['scripts/build-installer-payload.mjs',payload],{stdio:'inherit'});
  if(captureProbe||activeTabProbe){
    const manifestPath=join(payload,'manifest.json');
    const manifest=JSON.parse(await readFile(manifestPath,'utf8'));
    if(activeTabProbe){
      manifest.permissions=[...new Set([...manifest.permissions,'activeTab'])];
      manifest.commands={...manifest.commands,_execute_action:{suggested_key:{default:'Ctrl+Shift+Y'}}};
      report.researchPermission='test-only activeTab action gesture; no all_urls';
    }else{
      manifest.host_permissions=[...new Set([...(manifest.host_permissions||[]),'<all_urls>'])];
      report.researchPermission='test-only <all_urls>; not production';
    }
    await copyFile('test/chrome-toolbar-page.mjs',join(payload,'test-only-toolbar-page.mjs'));
    await writeFile(manifestPath,JSON.stringify(manifest));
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
  let lib=await openLibrary(id);
  assert.equal(await evaluate(lib.sessionId,'typeof chrome.pdfViewerPrivate'),'undefined');
  assert.match(await evaluate(lib.sessionId,'chrome.identity.getRedirectURL("swordlab")'),new RegExp('^https://'+id+'\\.chromiumapp\\.org/'));
  await grantFiles(id);
  await wait(()=>evaluate(lib.sessionId,'chrome.extension.isAllowedFileSchemeAccess()'),'file access');
  const online=(await command(lib,'enroll-link',{url})).book;
  const local=(await command(lib,'enroll-link',{url:localUrl})).book;
  const web=(await command(lib,'enroll-link',{url:origin+'/article'})).book;
  assert.equal(web.kind,'web');assert.equal(local.type,'local');
  assert.equal((await getBooks(lib)).length,3);
  passed('stable distribution installs; identity API; local/online PDF and webpage enrollment',{id,version:await evaluate(lib.sessionId,'chrome.runtime.getManifest().version')});

  let tab=await openPdf(url+'#page=6');
  assert.equal((await visiblePage('online native #page=6',6)).page,6);
  await observeCapture(lib,url,'online-page6',6);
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
  await observeCapture(lib,url,'online-after-scroll',turned.page);
  const tabState=await evaluate(lib.sessionId,'chrome.tabs.query({}).then(ts=>ts.find(t=>t.url?.startsWith('+JSON.stringify(url)+')))');
  assert.ok(tabState);assert.equal(tabState.url,url+'#page=6','tabs URL does not report scrolling');
  const capture=await command(lib,'refresh-native-progress');
  assert.equal(capture.sampled,false);assert.equal((await findBook(lib,online.id)).progress,undefined);
  passed('native viewer page and extension-visible tab URL differ after scroll',{nativePage:turned.page,tabUrlFragment:'#page=6',privateApi:'unavailable'});
  await closeTab(tab.targetId);
  await wait(async()=>!(await viewer()),'old native viewer closed');
  tab=await openPdf(url);
  const reopened=await visiblePage('online reopen without fragment');
  passed('native same-URL reopen observation',{previous:turned.page,reopened:reopened.page});
  await closeTab(tab.targetId);
  await wait(async()=>!(await viewer()),'online viewer closed');

  tab=await openPdf(localUrl+'#page=4');
  await visiblePage('local native #page=4',4);
  await observeCapture(lib,localUrl,'local-page4',4);
  await closeTab(tab.targetId);await wait(async()=>!(await viewer()),'local viewer closed');
  passed('local and online #page=N restore actual native page');

  if(captureProbe||activeTabProbe){
    for(const page of [1,2,3,5,8,9,10,11,12]){
      tab=await openPdf(url+'#page='+page);
      await visiblePage('native numeric OCR fixture '+page,page);
      await sleep(600);
      await observeCapture(lib,url,'numeric-page'+page,page);
      await closeTab(tab.targetId);
      await wait(async()=>!(await viewer()),'numeric fixture closed');
    }
  }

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
  report.result='passed';
} catch(error){
  report.error=error.stack||String(error);throw error;
} finally{
  await chrome?.stop().catch(()=>{});portal?.kill();server.closeAllConnections();await new Promise(r=>server.close(r));
  if(process.env.ORNA_CHROME_REPORT)await writeFile(process.env.ORNA_CHROME_REPORT,JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify(report,null,2));
  await rm(temp,{recursive:true,force:true});
}
