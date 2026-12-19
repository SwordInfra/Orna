import {waitForAsync,waitForCloudMode} from './browser-wait.mjs';
import {setFixtureCredential} from './browser-fixture-login.mjs';
// One real Edge browser per independently hosted runner. Only production
// Orna Cloud can carry page state between the hosts; no profile/backup artifact.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,readFile,writeFile,rm,stat,cp} from 'node:fs/promises';
import {tmpdir,hostname} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {libraryKey} from '../src/cloud-library.mjs';
import {verifyCloudUpgrade} from './cloud-upgrade-evidence.mjs';
import {recordKey} from '../src/cloud-progress.mjs';
import {edgePdfRecordId,parseEdgeProgress} from '../src/native-progress.mjs';
import {cloudReaderPath} from '../src/core.mjs';
import {openProductionSession,assertScenarioSettings,productionAcceptanceIdentity} from './production-cloud-auth.mjs';
import {runChromeNative} from './linux-chrome-native.mjs';
import {waitEdgeCDP,startEdgeWithRetry} from './edge-startup.mjs';
import {fixturePdf} from './native-pdf-fixture.mjs';
import {replaceUpgradePayload,verifyUpgradeRetention,verifyNativeResume,verifyPermissionRetention} from './upgrade-retention-evidence.mjs';

const executable='/usr/bin/microsoft-edge-stable';
const role=process.env.ORNA_ROLE,mode=process.env.ORNA_ACCEPTANCE_MODE;
assert.ok(['A','B'].includes(role)&&['smoke','production','upgrade'].includes(mode));
const production=mode==='production',upgrade=mode==='upgrade';
const productionIdentity=production?productionAcceptanceIdentity():null;
const fixtureId=productionIdentity?.id??(await readFile('test/fixtures/upgrade/extension-id.txt','utf8')).trim();
const oldPayload=process.env.ORNA_OLD_PAYLOAD;

const pair=process.env.ORNA_ACCEPTANCE_PAIR||'edge';
assert.ok(['edge','mixed'].includes(pair));
const mixedChrome=pair==='mixed'&&role==='B';
const scenario=upgrade?'upgrade_retention':process.env.ORNA_ACCEPTANCE_SCENARIO||'progress';
const cloudUpgrade=production&&scenario==='cloud_upgrade',offUpgrade=production&&scenario==='off_upgrade',withUpgrade=upgrade||cloudUpgrade||offUpgrade;
if(withUpgrade)assert.ok(oldPayload,'pinned old release payload required');
const direction=process.env.ORNA_ACCEPTANCE_DIRECTION||'edge_to_chrome';
assert.ok(['edge_to_chrome','chrome_to_edge'].includes(direction));
const uploader=direction==='edge_to_chrome'?'A':'B';
const brand=role==='A'?'Edge':'Chrome',peer=role==='A'?'Chrome':'Edge';
assert.ok(['progress','library_storage','local_pdf_storage','upgrade_retention','cloud_upgrade','off_upgrade'].includes(scenario));
if(scenario!=='progress')assert.ok((production||upgrade)&&pair==='mixed','storage acceptance requires production mixed pair');
const run=process.env.GITHUB_RUN_ID,attempt=process.env.GITHUB_RUN_ATTEMPT;
assert.match(run||'',/^\d+$/);assert.match(attempt||'',/^\d+$/);
const home='/home/orna-ci-'+role.toLowerCase();
const url='https://mozilla.github.io/pdf.js/web/compressed.tracemonkey-pldi-09.pdf?orna-ci='+run+'-'+attempt+(offUpgrade?'-'+role:'');
const localDir='/tmp/orna-local-acceptance-'+run+'-'+attempt+(offUpgrade?'-'+role:'');
const localPath=join(localDir,'Orna 本地 PDF (acceptance).pdf');
const localUrl=pathToFileURL(localPath).href;
let localFixtureCreated=false;
const temp=await mkdtemp(join(tmpdir(),'orna-cross-runner-'));
const payload=join(temp,'extension');
const digest=value=>createHash('sha256').update(value).digest('hex');
const report={role,mode,scenario,direction,run,attempt,commit:process.env.GITHUB_SHA,host:digest(hostname()),boot:digest((await readFile('/proc/sys/kernel/random/boot_id','utf8')).trim()),cases:[],result:'failed'};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const wait=async(fn,label,ms=45000)=>{
  const end=Date.now()+ms;let last;
  while(Date.now()<end){try{const v=await fn();if(v)return v;}catch(e){last=e.message;}await sleep(500);}
  throw Error('Timed out: '+label+(last?' ('+last+')':''));
};
function passed(name,details={}){report.cases.push({name,...details});console.log('PASS',name,JSON.stringify(details));}
let devices=[];
async function launch(home,initialize=true){
  const profile=join(home,'.config','microsoft-edge');
  await mkdir(profile,{recursive:true});
  // Retry only CDP startup, before interacting with the old or upgraded
  // extension. Reuse the same profile and never retry acceptance assertions.
  const {device:d,info:{port,info}}=await startEdgeWithRetry(async()=>{
    await rm(join(profile,'DevToolsActivePort'),{force:true});
    const proc=spawn(executable,['--headless=new','--no-sandbox','--remote-debugging-port=0','--user-data-dir='+profile,'--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-component-update','--disable-dev-shm-usage','--renderer-process-limit=4',...(initialize?['--load-extension='+payload]:[]),'--window-size=1200,850','about:blank'],{env:{...process.env,HOME:home},stdio:['ignore','ignore','pipe']});
    let stderr='',spawnError;
    proc.stderr.on('data',c=>{stderr=(stderr+c).slice(-8000);});
    proc.on('error',error=>{spawnError=error;});
    const stopped=()=>Boolean(spawnError||proc.exitCode!==null||proc.signalCode!==null);
    const awaitExit=async ms=>{
      if(stopped())return;
      let done;
      try{await Promise.race([new Promise(r=>{done=r;proc.once('exit',r);}),sleep(ms)]);}
      finally{if(done)proc.removeListener('exit',done);}
    };
    const d={proc,profile,async stop(){
      if(stopped())return;
      if(d.send)await d.send('Browser.close').catch(()=>{});
      d.ws?.close();await d.browser?.close().catch(()=>{});
      if(!stopped()){
        proc.kill('SIGTERM');await awaitExit(5000);
        if(!stopped()){proc.kill('SIGKILL');await awaitExit(3000);}
      }
      if(!stopped())throw Error('Edge process did not exit; refusing another launch');
    },ready:()=>waitEdgeCDP({
      readPort:()=>readFile(join(profile,'DevToolsActivePort'),'utf8'),
      fetchVersion:async port=>{
        const response=await fetch('http://127.0.0.1:'+port+'/json/version',{signal:AbortSignal.timeout(2000)});
        return response.ok?response.json():null;
      },
      processState:()=>stopped()?'exit='+proc.exitCode+' signal='+proc.signalCode+' '+(spawnError?.message||'')+' '+stderr:null,
      diagnostic:()=>stderr
    })};
    // Keep even failed attempts available for final best-effort cleanup.
    devices.push(d);
    return d;
  },{onFailure:(error,attempt)=>{
    (report.startupFailures??=[]).push({home,attempt,error:error.message});
    console.error('Edge startup attempt '+attempt+' failed:',error.message);
  }});
  d.browser=await chromium.connectOverCDP('http://127.0.0.1:'+port);
  d.ws=new WebSocket(info.webSocketDebuggerUrl);
  await new Promise((r,j)=>{d.ws.onopen=r;d.ws.onerror=j;});
  let id=0;const pending=new Map();
  d.ws.onmessage=e=>{const x=JSON.parse(e.data);if(pending.has(x.id)){const [r,j,t]=pending.get(x.id);clearTimeout(t);pending.delete(x.id);x.error?j(Error(x.error.message)):r(x.result);}};
  d.send=(method,params={},sessionId)=>new Promise((r,j)=>{const n=++id,t=setTimeout(()=>{pending.delete(n);j(Error('CDP timeout '+method));},5000);pending.set(n,[r,j,t]);d.ws.send(JSON.stringify({id:n,method,params,...(sessionId?{sessionId}:{})}));});
  const ext=initialize?await wait(async()=>(await d.send('Target.getTargets')).targetInfos.find(t=>t.type==='service_worker'&&t.url.endsWith('/src/background.js')),'extension worker'):{url:'chrome-extension://'+fixtureId+'/src/background.js'};
  d.ctx=d.browser.contexts()[0];d.lib=await d.ctx.newPage();
  if(initialize){
  if(withUpgrade){
    const manager=await d.ctx.newPage();
    await manager.goto('edge://extensions/');
    await manager.waitForFunction(()=>typeof chrome.developerPrivate?.updateProfileConfiguration==='function');
    await manager.evaluate(()=>chrome.developerPrivate.updateProfileConfiguration({inDeveloperMode:true}));
    await manager.waitForFunction(()=>chrome.developerPrivate.getProfileConfiguration().then(c=>c.inDeveloperMode===true));
    await manager.close();
  }
  await d.lib.goto('chrome-extension://'+new URL(ext.url).host+'/src/welcome.html');
  await waitForAsync(d.lib,async()=>(await chrome.storage.local.get('welcomeIntroduced')).welcomeIntroduced===true);
  await d.lib.evaluate(()=>chrome.storage.local.set({welcomeAuthorizationPending:false}));
  }
  await d.lib.goto('chrome-extension://'+new URL(ext.url).host+'/src/library.html');
  await d.lib.waitForSelector('#category-filter .category-trigger');
  assert.equal(await d.lib.evaluate(()=>chrome.extension.isAllowedFileSchemeAccess()),true,'file URL access required');
  d.clientId=new URL(ext.url).host;
  assert.equal(d.clientId,fixtureId,'acceptance extension identity');
  return d;
}
async function setAcceptanceCredential(d,credential){
  if(d.chrome)await d.chrome.setCredential(credential);
  else d.lib=await setFixtureCredential(d.lib,credential);
}
async function call(d,namespace,type,params={}){
  const result=await d.lib.evaluate(({namespace,type,params})=>import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.send({namespace,type,...params})),{namespace,type,params});
  assert.equal(result.ok,true,result.error);return result;
}
const command=(d,type,params)=>call(d,'weblibrary',type,params);
async function sync(d){
  const result=await call(d,'orna-cloud','sync');
  if(result.syncState!=='syncing')return result;
  return wait(async()=>{
    const state=await call(d,'orna-cloud','snapshot');
    return state.syncState!=='syncing'&&state;
  },'in-flight cloud batch');
}
const book=(d,source=url)=>d.lib.evaluate(url=>import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(store=>store.list()).then(x=>(x.books||[]).find(b=>b.url===url)),source);
async function viewerPage(d){
  const target=(await d.send('Target.getTargets')).targetInfos.find(t=>t.type==='webview'&&t.url.includes('/edge_pdf/'));
  if(!target)return null;
  let sid;
  try{
    sid=(await d.send('Target.attachToTarget',{targetId:target.targetId,flatten:true})).sessionId;
    const v=await d.send('Runtime.evaluate',{expression:'document.querySelector("#pageselector")?.value',returnByValue:true},sid);
    return Number(v.result.value)||null;
  }finally{if(sid)await d.send('Target.detachFromTarget',{sessionId:sid}).catch(()=>{});}
}
async function turn(d,tab,delta,check){
  await tab.bringToFront();await tab.mouse.move(600,500);await tab.mouse.wheel(0,delta);
  return wait(async()=>{const p=await viewerPage(d);return p&&check(p)?p:null;},'native PDF page changed');
}
async function capture(d,p,source=url){
  const start=Date.now();
  await d.lib.bringToFront();
  await wait(async()=>{const result=await command(d,'refresh-native-progress');const b=await book(d,source);return result.sampled&&b?.progress?.page===p;},'native SQLite capture p'+p,150000);
  const discovered=await d.lib.evaluate(()=>chrome.storage.local.get('nativeProgressDb').then(x=>x.nativeProgressDb));
  assert.equal(discovered,pathToFileURL(join(d.profile,'Default','Pdf','pdfSQLite')).href,'must discover own native database');
  assert.ok((await stat(join(d.profile,'Default','Pdf','pdfSQLite'))).size>0);
  return Date.now()-start;
}
async function edgeArchiveEvidence(d,source,signed){
  const b=await book(d,source),u=new URL(signed);
  const key=edgePdfRecordId(signed),pathKey=edgePdfRecordId(u.origin+u.pathname);
  const result={page:b?.progress?.page??null,guard:b?.nativeProgressRestore??null,guardSource:b?.nativeProgressRestoreSource??null,samplePage:b?.nativeProgressSample?.page??null,sampleKnown:b?.nativeProgressSample!==undefined,aliasKeyMatches:b?.cloudReader?.nativeKey===key,readerKeyMatches:b?.nativeReaderKey===key};
  try{
    const bytes=await readFile(join(d.profile,'Default','Pdf','pdfSQLite'));
    const rows=parseEdgeProgress(bytes,new Set([key,pathKey]));
    result.signedRowPage=rows.get(key)?.page??null;
    result.pathOnlyRowPage=rows.get(pathKey)?.page??null;
  }catch{result.nativeSnapshotUnavailable=true;}
  return result;
}
async function resume(d,p){
  const b=await book(d),start=Date.now();
  await command(d,'open-record',{bookId:b.id});
  if(d.chrome)return {tab:await d.chrome.restored(url+'#page='+p,p),ms:Date.now()-start};
  const tab=await wait(()=>d.ctx.pages().find(t=>t.url()===url+'#page='+p),'resume URL p'+p);
  await wait(async()=>await viewerPage(d)===p,'actual Edge reader restored p'+p);
  return {tab,ms:Date.now()-start};
}

// Navigate through the native reader's page selector, not extension storage
// or SQLite. CDP supplies normal keyboard input to the viewer.
async function selectPage(d,tab,p){
  await tab.bringToFront();
  const target=await wait(async()=>(await d.send('Target.getTargets')).targetInfos.find(t=>t.type==='webview'&&t.url.includes('/edge_pdf/')),'native viewer');
  const sid=(await d.send('Target.attachToTarget',{targetId:target.targetId,flatten:true})).sessionId;
  try{
    const result=await d.send('Runtime.evaluate',{expression:'(()=>{const e=document.querySelector("#pageselector");if(!e)return false;e.focus();e.select();return true})()',returnByValue:true},sid);
    assert.equal(result.result.value,true,'native page selector');
    await d.send('Input.insertText',{text:String(p)},sid);
    await d.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,nativeVirtualKeyCode:13},sid);
    await d.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,nativeVirtualKeyCode:13},sid);
  }finally{await d.send('Target.detachFromTarget',{sessionId:sid}).catch(()=>{});}
  await wait(async()=>await viewerPage(d)===p,'native page selector p'+p);
}
let session;
async function pdfEvidence(source){
  // Only the public fixture and its authorized archive are fetched.
  // Never log signed URLs or response bodies.
  try{
    const response=await fetch(source,{redirect:'error',signal:AbortSignal.timeout(30000)});
    if(!response.ok)throw Error('PDF HTTP response failed');
    const bytes=Buffer.from(await response.arrayBuffer());
    if(bytes.subarray(0,5).toString()!=='%PDF-')throw Error('Invalid PDF');
    return {bytes:bytes.length,sha256:digest(bytes)};
  }catch{throw Error('PDF integrity download failed');}
}
async function acceptLibraryStorage(d){
  assert.equal(session.pdfPolicy.online,true,'Enable online PDF storage for the dedicated acceptance account');
  assert.equal(session.pdfPolicy.preference,'cloud','Set online PDF preference to cloud for the dedicated acceptance account');
  const web='https://mozilla.github.io/pdf.js/?orna-ci='+run+'-'+attempt;
  const pdfTitle='Orna acceptance PDF',webTitle='Orna acceptance web',renamed='Orna acceptance renamed PDF';
  const snapshot=async()=>{
    const pdf=await book(d),article=await book(d,web);
    return pdf&&article?{pdf,article}:null;
  };
  const metadata=({pdf,article})=>({pdf:{kind:pdf.kind,url:pdf.url,title:pdf.title},web:{kind:article.kind,url:article.url,title:article.title}});
  const stored=async id=>(await call(d,'orna-pdf-storage','snapshot')).records?.[id]?.status==='stored';
  const poll=async(fn,label)=>wait(async()=>{await sync(d);return fn();},label,300000);
  if(role===uploader){
    assert.equal(await book(d),undefined,'unique fixture must not exist before enrollment');
    assert.equal(await book(d,web),undefined,'unique web fixture must not exist');
    await command(d,'enroll-link',{url,title:pdfTitle});
    await command(d,'enroll-link',{url:web,title:webTitle});
    const saved=await snapshot();
    assert.equal(saved.pdf.kind,'pdf');assert.equal(saved.article.kind,'web');
    passed(brand+' saved PDF and web records');
    await call(d,'orna-cloud','consent');
    await poll(()=>stored(saved.pdf.id),brand+' archive stored');
    report.file=await pdfEvidence(url);
    passed(brand+' observed R2 stored');
    const updated=await poll(async()=>{const s=await snapshot();return s?.pdf.title===renamed&&s;},peer+' reverse rename');
    report.records=metadata(updated);
    passed(brand+' received '+peer+' rename');
  }else{
    const restored=await poll(snapshot,'catalog restored without enrollment');
    assert.equal(restored.pdf.title,pdfTitle);assert.equal(restored.article.title,webTitle);
    assert.equal(restored.pdf.kind,'pdf');assert.equal(restored.article.kind,'web');
    passed(brand+' restored records without enrollment');
    await poll(()=>stored(restored.pdf.id),brand+' sees stored archive');
    await command(d,'open-record',{bookId:restored.pdf.id});
    const alias=(await book(d)).cloudReader;
    assert.ok(alias?.path,'cloud reader must bind R2 to original record');
    if(d.chrome){
      const opened=await d.chrome.restoredArchive(alias.path,1);
      assert.ok(cloudReaderPath(opened.url)===alias.path,'native tab must use R2 signed URL');
      report.file=await pdfEvidence(opened.url);
      await d.chrome.close(opened);
    }else{
      const tab=await wait(()=>d.ctx.pages().find(t=>cloudReaderPath(t.url())===alias.path),'Edge signed R2 reader');
      await wait(async()=>await viewerPage(d)===1,'actual Edge R2 PDF page');
      report.file=await pdfEvidence(tab.url());
      await tab.close();
    }
    assert.equal((await book(d)).url,url,'archive must not replace source URL');
    assert.equal(await d.lib.evaluate(()=>chrome.permissions.contains({origins:['https://mozilla.github.io/*']})),false,'receiver must remain unable to independently upload source PDF');
    passed(brand+' opened native reader from R2');
    // Drain reader-close background work before issuing the metadata edit.
    // Validate the local mutation independently of the network round trip.
    await sync(d);
    const current=await book(d);
    assert.equal(current.id,restored.pdf.id,'native reader must preserve record identity');
    await command(d,'rename-record',{bookId:current.id,title:renamed});
    assert.equal((await book(d)).title,renamed,'local rename must persist before cloud sync');
    passed(brand+' local rename persisted');
    const renameState=()=>d.lib.evaluate(async({source,original,renamed})=>{
      const {records:fixtureRecords,storage:fixtureStorage,cache:fixtureCache}=await import(chrome.runtime.getURL('src/_test-library-access.mjs'));
      const {LIBRARY_KEY}=await import(chrome.runtime.getURL('src/cloud-library.mjs'));
      const data=await (await fixtureRecords()).list([LIBRARY_KEY]);
      const state=data[LIBRARY_KEY],book=data.books.find(b=>b.url===source);
      const known=Object.values(state?.known||{}).find(r=>r.payload?.url===source);
      const pending=Object.values(state?.pending||{}).find(r=>r.payload?.url===source);
      const title=t=>t===original?'original':t===renamed?'renamed':t===undefined?'absent':'other';
      return {local:title(book?.title),known:title(known?.payload?.title),revision:known?.revision??null,pending:title(pending?.payload?.title),cursor:state?.cursor??null};
    },{source:url,original:pdfTitle,renamed});
    report.rename={before:await renameState()};
    try{
      const result=await sync(d);
      report.rename.after=await renameState();
      report.rename.syncState=result.syncState||null;
    }finally{console.log('RENAME EVIDENCE',JSON.stringify(report.rename));}

    await poll(async()=>{const s=await snapshot(),state=await renameState();return s?.pdf.title===renamed&&state.known==='renamed'&&s;},'renamed metadata saved');
    report.records=metadata(await snapshot());
    passed(brand+' published record rename');
  }
}
async function upgradeCloudDevice(d){
  const expected=JSON.parse(await readFile('manifest.json','utf8')).version;
  const snapshot=async()=>{
    const auth=await call(d,'swordlab-account','status');
    assert.equal(auth.state,'signed-in');assert.equal(auth.user.id,session.userId);
    const local=await d.lib.evaluate(async({source,token,expiresAt})=>{
      const {records:fixtureRecords,storage:fixtureStorage,cache:fixtureCache}=await import(chrome.runtime.getURL('src/_test-library-access.mjs'));
      const {books,shelves}=await (await fixtureRecords()).list(['shelves']);
      const {swordlabAccountCredential:c,ornaDirectReloadAttempt}=await chrome.storage.local.get(['swordlabAccountCredential','ornaDirectReloadAttempt']);
      const {ornaCloudProgressV1:cfg}=await (await fixtureStorage()).get('ornaCloudProgressV1');
      const matches=books.filter(b=>b.url===source),b=matches[0];
      if(!b)return null;
      return {version:chrome.runtime.getManifest().version,extensionId:chrome.runtime.id,credential:c?.token===token&&c?.expiresAt===expiresAt?'retained':null,device:cfg?.deviceId,reloadAttempt:ornaDirectReloadAttempt,record:{id:b.id,localId:b.cloudLocalId,title:b.title,category:b.shelfId,status:b.readingStatus,page:b.progress?.page,count:matches.length},categoryName:shelves.find(x=>x.id===b.shelfId)?.name};
    },{source:localUrl,token:session.token,expiresAt:session.expiresAt});
    assert.ok(local?.credential,'original credential must be retained');
    assert.equal(local.categoryName,'Orna upgrade '+run+'-'+attempt);
    const b=await book(d,localUrl);
    const key=await libraryKey(session.userId,{kind:'record',source:'local_pdf',local_id:b.cloudLocalId});
    const metadata=await d.lib.evaluate(key=>(import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.storage()).then(storage=>storage.get('ornaCloudLibraryV1'))).then(x=>x.ornaCloudLibraryV1?.known?.[key]?.pdf_metadata),key);
    const remote=await session.pull(await recordKey(session.userId,b));
    assert.ok(remote);
    return {...local,account:digest(session.userId),settings:await session.settings(),archive:await session.archiveEvidence(key,metadata),remote:{page:remote.page,revision:remote.revision,deviceId:remote.device_id}};
  };
  const poll=(fn,label)=>wait(async()=>{await sync(d);return fn();},label,180000);
  const before=await poll(async()=>{const s=await snapshot();return s.record.page===7&&s.remote.page===7&&s;},'old version cloud data and cover');
  assert.equal(before.version,'0.0.48');
  await activateUpgrade(d);
  const after=await poll(async()=>{const s=await snapshot();verifyCloudUpgrade(before,s,expected);return s;},'cloud data after upgrade');
  if(d.chrome)await d.chrome.restart();else{await d.stop();d=await launch(home,false);}
  const restarted=await poll(async()=>{const s=await snapshot();verifyCloudUpgrade(before,s,expected);return s;},'cloud data after restart');
  report.upgrade={before,after,restarted};report.version=expected;
  passed(brand+' upgrade and restart retained authenticated cloud data',{from:before.version,to:expected});
  return d;
}
async function acceptLocalPdfStorage(d){
  const title='Orna acceptance local PDF',renamed='Orna acceptance renamed local PDF';
  const readyUrl='https://example.com/?orna-upgrade-ready='+run+'-'+attempt;
  const getBook=()=>book(d,localUrl);
  const poll=(fn,label)=>wait(async()=>{await sync(d);return fn();},label,300000);
  const stored=async id=>(await call(d,'orna-pdf-storage','snapshot')).records?.[id]?.status==='stored';
  const metadata=b=>({kind:b.kind,type:b.type,url:b.url,cloudLocalId:b.cloudLocalId,title:b.title});
  const proof=r=>({page:r.page,revision:r.revision,deviceId:r.device_id});
  const remote=async b=>session.pull(await recordKey(session.userId,b));
  const resumeSource=async page=>{
    await command(d,'open-record',{bookId:(await getBook()).id});
    const destination=localUrl+'#page='+page;
    const alias=(await getBook()).cloudReader;
    // The source record may resume from its available local file or its
    // archive. Report the actual source; missing-file receiver MUST use R2.
    report.sourceResume=alias?.path?'r2':'local';
    if(d.chrome)return alias?.path?d.chrome.restoredArchive(alias.path,page):d.chrome.restored(destination,page);
    const tab=await wait(()=>d.ctx.pages().find(t=>alias?.path?cloudReaderPath(t.url())===alias.path:t.url()===destination),'native source resume URL');
    await wait(async()=>await viewerPage(d)===page,'Edge native local record page '+page);
    return tab;
  };
  const close=tab=>d.chrome?d.chrome.close(tab):tab.close();
  if(role===uploader){
    assert.equal(await getBook(),undefined,'unique local fixture must not exist before enrollment');
    await mkdir(localDir);localFixtureCreated=true;
    const bytes=fixturePdf('Orna local '+run+' '+attempt);await writeFile(localPath,bytes,{flag:'wx'});
    report.file={bytes:bytes.length,sha256:digest(bytes)};
    const category=cloudUpgrade?(await command(d,'create-category',{name:'Orna upgrade '+run+'-'+attempt})).category:null;
    const added=await command(d,'enroll-link',{url:localUrl,title,...(category?{shelfId:category.id}:{})});
    if(cloudUpgrade)await command(d,'set-reading-status',{bookId:added.book.id,status:'reading'});
    assert.equal(added.book.type,'local');assert.equal(added.book.url,localUrl);
    passed(brand+' saved local PDF');
    await call(d,'orna-cloud','consent');
    const saved=await poll(async()=>{const b=await getBook();return b?.cloudLocalId&&await stored(b.id)&&b;},brand+' local archive stored');
    passed(brand+' observed local R2 stored');
    // Real native page capture; never seed a synthetic progress row.
    if(d.chrome){
      const tab=await d.chrome.open(localUrl+'#page=1',1);
      assert.equal(await d.chrome.track(tab,saved,1,7),7);
    }else{
      const tab=await d.ctx.newPage();await tab.goto(localUrl,{waitUntil:'domcontentloaded'});
      await wait(()=>viewerPage(d),'Edge local native reader');
      await selectPage(d,tab,7);await capture(d,7,localUrl);await close(tab);
    }
    const first=await poll(async()=>{const r=await remote(saved);return r?.page===7&&r;},'local source native page 7 persisted');
    report.first=proof(first);
    if(cloudUpgrade){
      d=await upgradeCloudDevice(d);
      await command(d,'enroll-link',{url:readyUrl,title:'Orna upgrade ready'});
      await sync(d);
    }
    const reverse=await poll(async()=>{const b=await getBook(),r=await remote(saved);return r?.page===3&&r.revision>first.revision&&b?.progress?.page===3&&r;},'reverse native page 3 persisted');
    report.reverse=proof(reverse);assert.notEqual(first.device_id,reverse.device_id);
    const resumed=await resumeSource(3);await close(resumed);
    passed(brand+' restored local native page 3');
    const updated=await poll(async()=>{const b=await getBook();return b?.title===renamed&&b;},'local reverse metadata');
    report.record=metadata(updated);passed(brand+' received '+peer+' local rename');
  }else{
    // Both hosts know only the synthetic path; the bytes exist exclusively on the uploader.
    await assert.rejects(stat(localPath),{code:'ENOENT'});
    passed(brand+' local source absent');
    const restored=await poll(async()=>{const b=await getBook();return b?.cloudLocalId&&b;},'restore local catalog without enrollment');
    assert.equal(restored.type,'local');assert.equal(restored.title,title);assert.equal(restored.url,localUrl);
    passed(brand+' restored local record without enrollment');
    await poll(()=>stored(restored.id),'receiver sees stored local archive');
    const first=await poll(async()=>{const b=await getBook(),r=await remote(restored);return r?.page===7&&b?.progress?.page===7&&r;},'receiver restored native page 7');
    report.first=proof(first);
    if(cloudUpgrade){
      await poll(()=>book(d,readyUrl),'source upgrade ready');
      d=await upgradeCloudDevice(d);
    }
    await assert.rejects(stat(localPath),{code:'ENOENT'});
    await command(d,'open-record',{bookId:restored.id});
    const alias=(await getBook()).cloudReader;
    assert.ok(alias?.path,'missing local source must open signed R2 archive');
    let tab,signed;
    if(d.chrome){tab=await d.chrome.restoredArchive(alias.path,7);signed=tab.url;}
    else{
      tab=await wait(()=>d.ctx.pages().find(t=>cloudReaderPath(t.url())===alias.path),'Edge signed local archive');
      await wait(async()=>await viewerPage(d)===7,'Edge native R2 page 7');signed=tab.url();
    }
    assert.equal(cloudReaderPath(signed),alias.path);
    report.file=await pdfEvidence(signed);
    passed(brand+' opened native R2 PDF page 7');
    if(d.chrome)assert.equal(await d.chrome.track(tab,await getBook(),7,3),3);
    else{
      await capture(d,7,localUrl);
      report.edgeArchive={before:await edgeArchiveEvidence(d,localUrl,signed)};
      try{await selectPage(d,tab,3);await capture(d,3,localUrl);}
      finally{
        report.edgeArchive.after=await edgeArchiveEvidence(d,localUrl,signed);
        console.log('EDGE ARCHIVE EVIDENCE',JSON.stringify(report.edgeArchive));
      }
      await close(tab);
    }
    const reverse=await poll(async()=>{const r=await remote(restored);return r?.page===3&&r.revision>first.revision&&r;},'receiver native page 3 persisted');
    assert.notEqual(first.device_id,reverse.device_id);report.reverse=proof(reverse);
    passed(brand+' published native page 3');
    await sync(d);
    const current=await getBook();
    assert.equal(current.id,restored.id);assert.equal(current.cloudLocalId,restored.cloudLocalId);
    await command(d,'rename-record',{bookId:current.id,title:renamed});
    const updated=await poll(async()=>{const b=await getBook();return b?.title===renamed&&b;},'receiver local rename');
    report.record=metadata(updated);passed(brand+' published local rename');
  }
}
async function activateUpgrade(d){
  if(d.chrome)await d.chrome.upgrade();
  else{
    const worker=await wait(async()=>(await d.send('Target.getTargets')).targetInfos.find(t=>t.type==='service_worker'&&t.url.endsWith('/src/background.js')),'old Edge worker');
    await replaceUpgradePayload(payload,join(temp,'candidate'),join(temp,'old-extension'));
    await d.lib.evaluate(()=>chrome.alarms.create('orna-installed-update',{when:Date.now()+100}));
    await wait(async()=>!(await d.send('Target.getTargets')).targetInfos.some(t=>t.targetId===worker.targetId),'old Edge worker reloaded');
    d.lib=await d.ctx.newPage();await d.lib.goto('chrome-extension://'+d.clientId+'/src/library.html');await d.lib.waitForSelector('#category-filter .category-trigger');
  }
}
async function acceptUpgrade(d){
  if(offUpgrade){
    session=await openProductionSession({email:process.env.ORNA_TEST_EMAIL,password:process.env.ORNA_TEST_PASSWORD,clientId:d.clientId,expectedMode:'off'});
    report.settings=assertScenarioSettings(scenario,await session.settings());
    report.account=digest(session.userId);
    await setAcceptanceCredential(d,session.credential);
    const auth=await call(d,'swordlab-account','status');
    assert.equal(auth.state,'signed-in');assert.equal(auth.user.id,session.userId);
    await waitForCloudMode(()=>call(d,'orna-cloud','status'),'off');
  }
  await mkdir(localDir);localFixtureCreated=true;
  await writeFile(localPath,fixturePdf('Orna upgrade fixture'));
  const category=(await command(d,'create-category',{name:'Upgrade retention'})).category;
  const local=(await command(d,'enroll-link',{url:localUrl,title:'Local upgrade PDF',shelfId:category.id})).book;
  const online=(await command(d,'enroll-link',{url,title:'Online upgrade PDF',shelfId:category.id})).book;
  const web=(await command(d,'enroll-link',{url:'https://example.com/?orna-upgrade='+run+(offUpgrade?'-'+role:''),title:'Upgrade article',shelfId:category.id})).book;
  for(const [b,status] of [[local,'reading'],[online,'finished'],[web,'unread']])await command(d,'set-reading-status',{bookId:b.id,status});
  if(d.chrome){
    const tab=await d.chrome.open(localUrl+'#page=1',1);
    assert.equal(await d.chrome.track(tab,local,1,7),7);
  }else{
    const tab=await d.ctx.newPage();await tab.goto(localUrl,{waitUntil:'domcontentloaded'});
    await wait(()=>viewerPage(d),'native local upgrade PDF');await selectPage(d,tab,7);await capture(d,7,localUrl);await tab.close();
  }
  const snapshot=async({quarantine=false}={})=>{
    const localSnapshot=await d.lib.evaluate(async quarantine=>{
    const {records:fixtureRecords,storage:fixtureStorage,cache:fixtureCache}=await import(chrome.runtime.getURL('src/_test-library-access.mjs'));
    let store=await fixtureRecords(),getCoverBlob=(await fixtureCache()).getCoverBlob;
    if(quarantine){
      const {libraryStorageKey,LIBRARY_LAYOUT_KEY}=await import(chrome.runtime.getURL('src/account-library-storage.mjs'));
      const raw=chrome.storage.local, marker=(await raw.get(LIBRARY_LAYOUT_KEY))[LIBRARY_LAYOUT_KEY];
      if(marker?.legacyOwner!=='quarantine')throw Error('Legacy migration marker unavailable');
      const {createRecordStore}=await import(chrome.runtime.getURL('src/record-store.mjs'));
      store=createRecordStore({get:async keys=>{
        const list=Array.isArray(keys)?keys:[keys],values=await raw.get(list.map(k=>libraryStorageKey('quarantine',k)));
        return Object.fromEntries(list.filter(k=>Object.hasOwn(values,libraryStorageKey('quarantine',k))).map(k=>[k,values[libraryStorageKey('quarantine',k)]]));
      }});
      // Legacy cover blobs are intentionally retained only under raw IDs.
      // The active library uses owner-qualified cache keys exclusively.
      getCoverBlob=(await import(chrome.runtime.getURL('src/cover-cache.mjs'))).getCoverBlob;
    }
    const {books,shelves}=await store.list(['shelves']);
    const stored=await chrome.storage.local.get(['swordlabAccountCredential','ornaDirectReloadAttempt']);
    const permissions=await chrome.permissions.getAll();
    if(permissions.origins?.includes('<all_urls>')){
      for(const origin of ['<all_urls>','http://*/*','https://*/*']){
        if(!await chrome.permissions.contains({origins:[origin]}))throw Error('Missing effective grant: '+origin);
      }
    }
    const rows=[];
    for(const b of books){
      const row={id:b.id,kind:b.kind,type:b.type,url:b.url,title:b.title,shelfId:b.shelfId,readingStatus:b.readingStatus,page:b.progress?.page,pageCount:b.pdfMetadata?.pageCount};
      if(b.kind==='pdf'&&b.type==='local'){
        const cover=await getCoverBlob(b.id);
        if(cover)row.coverHash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await cover.arrayBuffer())),x=>x.toString(16).padStart(2,'0')).join('');
      }
      rows.push(row);
    }
    for(const row of rows)if(row.type!=='local'){delete row.pageCount;delete row.page;}
    return {version:chrome.runtime.getManifest().version,id:chrome.runtime.id,fileAccess:await chrome.extension.isAllowedFileSchemeAccess(),permissions:{permissions:[...(permissions.permissions||[])].sort(),origins:[...(permissions.origins||[])].sort()},shelves:shelves.slice().sort((a,b)=>a.id.localeCompare(b.id)),books:rows.sort((a,b)=>a.id.localeCompare(b.id)),signedOut:!stored.swordlabAccountCredential,reloadAttempt:stored.ornaDirectReloadAttempt};
    },quarantine);
    if(offUpgrade){
      const auth=await call(d,'swordlab-account','status');
      assert.equal(auth.state,'signed-in');assert.equal(auth.user.id,session.userId);
      const cloud=await call(d,'orna-cloud','status');
      const storage=await call(d,'orna-pdf-storage','snapshot');
      const credentialRetained=await d.lib.evaluate(async expected=>{
        const c=(await chrome.storage.local.get('swordlabAccountCredential')).swordlabAccountCredential;
        return Boolean(c?.user?.id===expected.userId||c?.token===expected.token&&c?.expiresAt===expected.expiresAt);
      },{token:session.token,expiresAt:session.expiresAt,user:{id:session.userId,name:'CI Reader',email:process.env.ORNA_TEST_EMAIL}});
      localSnapshot.off={account:digest(auth.user.id),credentialRetained,settings:await session.settings(),disabled:cloud.state==='disabled'&&cloud.mode==='off',storageDisabled:Object.keys(storage.records||{}).length===0};
    }
    return localSnapshot;
  };
  const before=await wait(async()=>{const s=await snapshot(),b=s.books.find(x=>x.id===local.id);return b?.page===7&&b.pageCount===12&&b.coverHash&&s;},'old version local progress and cover',120000);
  assert.equal(before.version,'0.0.48');
  assert.equal(before.id,d.clientId);
  if(d.chrome)assert.ok(before.permissions.permissions.includes('activeTab'));
  passed(brand+' old version real data populated',{version:before.version,page:7,records:3});
  const expected=JSON.parse(await readFile('manifest.json','utf8')).version;
  await activateUpgrade(d);
  const after=await snapshot({quarantine:true});
  verifyUpgradeRetention(before,after,expected,{signedInOff:offUpgrade});
  assert.equal((await d.lib.evaluate(async()=>{const {records}=await import(chrome.runtime.getURL('src/_test-library-access.mjs'));return (await (await records()).list()).books.length;})),0,'legacy shared records must be locked, not silently assigned');
  passed(brand+' automatic reload preserved the locked legacy bytes and permissions',{from:before.version,to:after.version});
  // Establish a new active account/guest baseline through ordinary commands.
  const baselineCategory=(await command(d,'create-category',{name:'Scoped upgrade baseline'})).category;
  const baselineLocal=(await command(d,'enroll-link',{url:localUrl,title:'Scoped local PDF',shelfId:baselineCategory.id})).book;
  await command(d,'set-reading-status',{bookId:baselineLocal.id,status:'reading'});
  // Native state is independent of Orna's library; exercise normal capture
  // and resume for the new owned record instead of unlocking legacy bytes.
  if(d.chrome){
    const tab=await d.chrome.open(localUrl+'#page=1',1);
    assert.equal(await d.chrome.track(tab,baselineLocal,1,7),7);
  }else{
    const tab=await d.ctx.newPage();await tab.goto(localUrl,{waitUntil:'domcontentloaded'});
    await wait(()=>viewerPage(d),'scoped local PDF');await selectPage(d,tab,7);await capture(d,7,localUrl);await tab.close();
  }
  const activeBefore=await wait(async()=>{const s=await snapshot();const b=s.books.find(x=>x.id===baselineLocal.id);return b?.page===7&&b.pageCount===12&&b.coverHash&&s;},'new scoped baseline progress, page count and cover',120000);
  if(d.chrome)await d.chrome.restart();else{await d.stop();d=await launch(home,false);}
  const restarted=await snapshot({quarantine:true});
  verifyUpgradeRetention({...before,permissions:activeBefore.permissions},restarted,expected,{signedInOff:offUpgrade});
  const activeAfter=await snapshot();
  assert.deepEqual(activeAfter.books,activeBefore.books,'new scoped library survives browser restart');
  assert.deepEqual(activeAfter.shelves,activeBefore.shelves);
  verifyPermissionRetention(activeBefore.permissions,activeAfter.permissions);
  const opened=await command(d,'open-record',{bookId:baselineLocal.id});
  if(d.chrome){const tab=await d.chrome.restored(localUrl+'#page=7',7);await d.chrome.close(tab);}
  else{
    const proof={url:null,nativePage:null,storedPage:null};
    try{
      const tab=await wait(()=>d.ctx.pages().find(t=>{try{const u=new URL(t.url());u.hash='';return u.href===localUrl;}catch{return false;}}),'restarted Edge opened local fixture');
      proof.url=tab.url();
      await tab.bringToFront();
      await wait(async()=>{proof.nativePage=await viewerPage(d);return proof.nativePage===7;},'restarted Edge restored native page 7');
      proof.url=tab.url();
      proof.storedPage=(await book(d,localUrl))?.progress?.page;
      verifyNativeResume(localUrl,7,proof);
      await tab.close();
    }finally{
      const b=await book(d,localUrl).catch(()=>null);
      const targets=await d.send('Target.getTargets').catch(()=>({targetInfos:[]}));
      let sqlitePage=null;
      try{sqlitePage=parseEdgeProgress(await readFile(join(d.profile,'Default','Pdf','pdfSQLite')),new Set([edgePdfRecordId(localUrl)])).get(edgePdfRecordId(localUrl))?.page??null;}catch{}
      console.log('EDGE RESTART EVIDENCE',JSON.stringify({fragment:proof.url?new URL(proof.url).hash:null,nativePage:proof.nativePage,storedPage:b?.progress?.page??null,sqlitePage,reusedTab:opened.timings?.reusedTab??false,nativeMs:opened.timings?.nativeMs??null,viewerCount:targets.targetInfos.filter(t=>t.type==='webview'&&t.url.includes('/edge_pdf/')).length,localTabCount:d.ctx.pages().filter(t=>t.url().startsWith('file:')).length}));
    }
  }
  report.upgrade={from:before.version,to:expected,stableId:true,records:3,coverRetained:true,permissionsRetained:true,restartRetained:true,page:7,legacyLocked:true,scopedRestartRetained:true};
  if(offUpgrade)report.offUpgrade={before,after,restarted};
  report.version=expected;
  passed(brand+' restart retained native page 7');
}
async function accept(d){
  if(upgrade||offUpgrade)return acceptUpgrade(d);
  if(scenario==='local_pdf_storage'||cloudUpgrade){assert.equal(await book(d,localUrl),undefined,'fresh profile must not contain local fixture');}
  if(scenario==='library_storage'&&role!==uploader){
    assert.equal(await book(d),undefined,'fresh receiving profile must not contain the PDF before authentication');
    assert.equal(await book(d,'https://mozilla.github.io/pdf.js/?orna-ci='+run+'-'+attempt),undefined);
    assert.equal(await d.lib.evaluate(()=>chrome.permissions.contains({origins:['https://mozilla.github.io/*']})),false,'receiver must not independently upload source PDF');
  }
  if(!production&&d.chrome){
    const saved=await command(d,'enroll-link',{url,title:'Orna acceptance fixture'});
    assert.ok(saved.book?.id);
    const tab=await d.chrome.open(url+'#page=7',7);
    assert.equal(await d.chrome.track(tab,saved.book,7,3),3);
    await d.chrome.restart();
    assert.equal((await book(d)).progress.page,3);
    const restored=await resume(d,3);
    await d.chrome.close(restored.tab);
    passed('native online PDF capture',{page:3});
    return;
  }
  if(production){
    session=await openProductionSession({email:process.env.ORNA_TEST_EMAIL,password:process.env.ORNA_TEST_PASSWORD,clientId:d.clientId});
    report.settings=assertScenarioSettings(scenario,await session.settings());
    passed('production scenario settings verified');
    // Normal PKCE-issued per-runner credentials, no fake auth or page injection.
    await setAcceptanceCredential(d,session.credential);
    report.account=digest(session.userId);
    const auth=await call(d,'swordlab-account','status');
    assert.equal(auth.state,'signed-in');assert.equal(auth.user.id,session.userId);
    await waitForCloudMode(()=>call(d,'orna-cloud','status'),'orna_cloud');
    passed('production authenticated account and cloud enabled');
    if(scenario==='library_storage'){await acceptLibraryStorage(d);return;}
    if(scenario==='local_pdf_storage'||cloudUpgrade){await acceptLocalPdfStorage(d);return;}
  }
  const key=production?await recordKey(session.userId,{tracked:true,kind:'pdf',url}):null;
  const getRemote=()=>session.pull(key);
  if(!production||role==='A'){
    if(production)assert.equal(await getRemote(),null,'unique run PDF must have no previous cloud record');
    const tab=await d.ctx.newPage();await tab.goto(url,{waitUntil:'domcontentloaded'});
    await wait(()=>viewerPage(d),'native online PDF');
    await selectPage(d,tab,7);
    await command(d,'enroll-link',{url,title:'Orna acceptance fixture'});
    const captureMs=await capture(d,7);
    passed('native online PDF capture',{page:7,captureMs});
    if(production){
      const started=Date.now();
      await sync(d);
      const row=await wait(async()=>{const r=await getRemote();return r?.page===7&&r;},'production D1 persisted page 7');
      assert.equal(row.revision,1);
      report.first={page:row.page,revision:row.revision,deviceId:row.device_id};
      passed('A writes page 7 to production',{syncMs:Date.now()-started,revision:row.revision});
      await tab.close();
      const reverse=await wait(async()=>{const r=await getRemote();return r?.page===3&&r.revision>row.revision&&r;},'B production reverse write',300000);
      assert.notEqual(reverse.device_id,row.device_id);
      report.reverse={page:reverse.page,revision:reverse.revision,deviceId:reverse.device_id};
      const restored=await resume(d,3);
      passed('A restores B page 3 from production',{resumeMs:restored.ms});
      await restored.tab.close();
    }else await tab.close();
  }else{
    const first=await wait(async()=>{const r=await getRemote();return r?.page===7&&r;},'A production write',300000);
    assert.equal(first.revision,1);
    report.first={page:first.page,revision:first.revision,deviceId:first.device_id};
    assert.equal(await book(d),undefined,'fresh profile must not have A record');
    await command(d,'enroll-link',{url,title:'Orna acceptance fixture'});
    const restored=await resume(d,7);
    passed('B restores A page 7 from production',{resumeMs:restored.ms});
    // Both drivers must observe real native page changes, never seed progress.
    let captureMs;
    if(d.chrome){
      const started=Date.now();
      assert.equal(await d.chrome.track(restored.tab,await book(d),7,3),3);
      captureMs=Date.now()-started;
    }else{
      await capture(d,7);
      await selectPage(d,restored.tab,3);
      captureMs=await capture(d,3);
    }
    await sync(d);
    const reverse=await wait(async()=>{const r=await getRemote();return r?.page===3&&r.revision>first.revision&&r;},'B production reverse write');
    assert.notEqual(reverse.device_id,first.device_id);
    report.reverse={page:reverse.page,revision:reverse.revision,deviceId:reverse.device_id};
    passed('B writes page 3 to production',{captureMs,revision:reverse.revision});
    if(d.chrome){
      await d.chrome.restart();
      const auth=await call(d,'swordlab-account','status');
      assert.equal(auth.state,'signed-in');
      assert.equal(auth.user.id,session.userId);
      assert.equal((await book(d)).progress.page,3);
      const resumed=await resume(d,3);
      await d.chrome.close(resumed.tab);
      passed('Chrome restart preserves login and restores page 3');
    }else await restored.tab.close();
  }
}
async function setupEdge(){
  report.edge=execFileSync(executable,['--version'],{encoding:'utf8'}).trim();
  if(withUpgrade){await cp(oldPayload,payload,{recursive:true});await cp(new URL('./browser-library-access.mjs',import.meta.url),join(payload,'src/_test-library-access.mjs'));}
  execFileSync(process.execPath,['scripts/build-extension-payload.mjs',withUpgrade?join(temp,'candidate'):payload,'--upgrade-fixture'],{stdio:'inherit'});
  const manifestPath=join(payload,'manifest.json'),manifest=JSON.parse(await readFile(manifestPath,'utf8'));
  report.version=manifest.version;
  if(production){
    // Equivalent to the user granting the optional SwordLab origin at login.
    // Only the disposable manifest grants it; all shipped JS/API URLs unchanged.
    manifest.key=productionIdentity.key;
    manifest.host_permissions.push('https://swordlab.dev/*');
    if(scenario==='library_storage'&&role===uploader)manifest.host_permissions.push('https://mozilla.github.io/*');
    await writeFile(manifestPath,JSON.stringify(manifest));
    if(cloudUpgrade||offUpgrade){
      const candidatePath=join(temp,'candidate','manifest.json');
      const candidate=JSON.parse(await readFile(candidatePath,'utf8'));
      candidate.key=productionIdentity.key;
      if(!candidate.host_permissions.includes('https://swordlab.dev/*'))candidate.host_permissions.push('https://swordlab.dev/*');
      await writeFile(candidatePath,JSON.stringify(candidate));
    }
  }
  return launch(home);
}
try{
  if(mixedChrome){
    await runChromeNative({
      oldPayload:withUpgrade?oldPayload:undefined,
      extensionIdentity:productionIdentity,
      // The archive receiver needs only R2 access, not source-site access.
      // Other native page-capture scenarios retain the real broad grant.
      grantInitialVisualAccess:!(scenario==='library_storage'&&role!==uploader),
      prepareManifest(manifest){
        if(production&&!manifest.host_permissions.includes('https://swordlab.dev/*'))manifest.host_permissions.push('https://swordlab.dev/*');
        if(scenario==='library_storage'&&role===uploader)manifest.host_permissions.push('https://mozilla.github.io/*');
      },
      async acceptance(driver,nativeReport){
        report.browser=driver.browser;report.version=driver.version;
        await accept({clientId:driver.id,lib:driver,chrome:driver});
        report.cases.push(...nativeReport.cases);
      }
    });
  }else await accept(await setupEdge());
  if(production){
    assert.deepEqual(await session.settings(),report.settings,'scenario settings changed during acceptance');
    report.authIdentity={id:productionIdentity.id,transport:'unpacked-public-key-fixture'};
  }
  report.result='passed';
}catch(e){
  // Never emit raw request headers, cookies, credentials or response bodies.
  report.error=e.message;throw e;
}finally{
  for(const d of devices.reverse())await d.stop().catch(()=>{});
  await session?.close();
  if(process.env.ORNA_EDGE_REPORT)await writeFile(process.env.ORNA_EDGE_REPORT,JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify(report,null,2));
  if(localFixtureCreated)await rm(localDir,{recursive:true,force:true});
  await rm(temp,{recursive:true,force:true});
}
