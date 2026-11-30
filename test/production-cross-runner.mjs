// One real Edge browser per independently hosted runner. Only production
// Orna Cloud can carry page state between the hosts; no profile/backup artifact.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,readFile,writeFile,rm,stat} from 'node:fs/promises';
import {tmpdir,hostname} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {recordKey} from '../src/cloud-progress.mjs';
import {openProductionSession} from './production-cloud-auth.mjs';
import {createEdgeNetworkProxy} from './edge-network-proxy.mjs';

const executable='/usr/bin/microsoft-edge-stable';
const role=process.env.ORNA_ROLE,mode=process.env.ORNA_ACCEPTANCE_MODE;
assert.ok(['A','B'].includes(role)&&['smoke','production'].includes(mode));
const production=mode==='production';
const run=process.env.GITHUB_RUN_ID,attempt=process.env.GITHUB_RUN_ATTEMPT;
assert.match(run||'',/^\d+$/);assert.match(attempt||'',/^\d+$/);
const home='/home/orna-ci-'+role.toLowerCase();
let url='https://mozilla.github.io/pdf.js/web/compressed.tracemonkey-pldi-09.pdf?orna-ci='+run+'-'+attempt;
const temp=await mkdtemp(join(tmpdir(),'orna-cross-runner-'));
const payload=join(temp,'extension');
const digest=value=>createHash('sha256').update(value).digest('hex');
const report={role,mode,run,attempt,host:digest(hostname()),boot:digest((await readFile('/proc/sys/kernel/random/boot_id','utf8')).trim()),cases:[],result:'failed'};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const wait=async(fn,label,ms=45000)=>{
  const end=Date.now()+ms;let last;
  while(Date.now()<end){try{const v=await fn();if(v)return v;}catch(e){last=e.message;}await sleep(500);}
  throw Error('Timed out: '+label+(last?' ('+last+')':''));
};
function passed(name,details={}){report.cases.push({name,...details});console.log('PASS',name,JSON.stringify(details));}
let devices=[];
let proxy;
async function launch(home){
  const profile=join(home,'.config','microsoft-edge');
  await mkdir(profile,{recursive:true});
  await rm(join(profile,'DevToolsActivePort'),{force:true});
  const proc=spawn(executable,['--headless=new','--no-sandbox','--remote-debugging-port=0','--user-data-dir='+profile,'--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-component-update','--disable-dev-shm-usage','--renderer-process-limit=4','--disable-quic','--proxy-server='+proxy.address,'--load-extension='+payload,'--window-size=1200,850','about:blank'],{detached:true,env:{...process.env,HOME:home},stdio:['ignore','ignore','pipe']});
  let stderr='';proc.stderr.on('data',c=>{stderr=(stderr+c).slice(-5000);});
  const exited=new Promise(r=>proc.once('exit',(code,signal)=>r({code,signal})));
  const d={proc,profile,async stop(crash=false){
    if(d.stopped)return d.stopped;
    if(crash){
      process.kill(-proc.pid,'SIGKILL');
    }else if(d.send)await d.send('Browser.close').catch(()=>{});
    else proc.kill();
    const outcome=await Promise.race([exited,sleep(12000).then(()=>null)]);
    if(!outcome){try{process.kill(-proc.pid,'SIGKILL');}catch{}throw Error('Edge did not exit');}
    if(crash)assert.equal(outcome.signal,'SIGKILL');
    else assert.equal(outcome.code,0,'normal browser exit must succeed');
    d.ws?.close();await d.browser?.close().catch(()=>{});
    return d.stopped={pid:proc.pid,at:Date.now(),...outcome};
  }};
  devices.push(d);
  const port=await wait(async()=>{if(proc.exitCode!==null||proc.signalCode!==null)throw Error(stderr);return (await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0];},'Edge CDP port',30000);
  const info=await (await fetch('http://127.0.0.1:'+port+'/json/version')).json();
  d.browser=await chromium.connectOverCDP('http://127.0.0.1:'+port);
  d.ws=new WebSocket(info.webSocketDebuggerUrl);
  await new Promise((r,j)=>{d.ws.onopen=r;d.ws.onerror=j;});
  let id=0;const pending=new Map();
  d.ws.onmessage=e=>{const x=JSON.parse(e.data);if(pending.has(x.id)){const [r,j,t]=pending.get(x.id);clearTimeout(t);pending.delete(x.id);x.error?j(Error(x.error.message)):r(x.result);}};
  d.send=(method,params={},sessionId)=>new Promise((r,j)=>{const n=++id,t=setTimeout(()=>{pending.delete(n);j(Error('CDP timeout '+method));},5000);pending.set(n,[r,j,t]);d.ws.send(JSON.stringify({id:n,method,params,...(sessionId?{sessionId}:{})}));});
  const ext=await wait(async()=>(await d.send('Target.getTargets')).targetInfos.find(t=>t.type==='service_worker'&&t.url.endsWith('/src/background.js')),'extension worker');
  d.ctx=d.browser.contexts()[0];d.lib=await d.ctx.newPage();
  await d.lib.goto('chrome-extension://'+new URL(ext.url).host+'/src/library.html');
  await d.lib.waitForSelector('#category-filter .category-trigger');
  assert.equal(await d.lib.evaluate(()=>chrome.extension.isAllowedFileSchemeAccess()),true,'file URL access required');
  d.clientId=new URL(ext.url).host;
  return d;
}
async function call(d,namespace,type,params={}){
  const result=await d.lib.evaluate(({namespace,type,params})=>chrome.runtime.sendMessage({namespace,type,...params}),{namespace,type,params});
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
const book=d=>d.lib.evaluate(url=>chrome.storage.local.get('books').then(x=>(x.books||[]).find(b=>b.url===url)),url);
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
async function capture(d,p){
  const start=Date.now();
  await d.lib.bringToFront();
  await wait(async()=>{const result=await command(d,'refresh-native-progress');const b=await book(d);return result.sampled&&b?.progress?.page===p;},'native SQLite capture p'+p,150000);
  const discovered=await d.lib.evaluate(()=>chrome.storage.local.get('nativeProgressDb').then(x=>x.nativeProgressDb));
  assert.equal(discovered,pathToFileURL(join(d.profile,'Default','Pdf','pdfSQLite')).href,'must discover own native database');
  assert.ok((await stat(join(d.profile,'Default','Pdf','pdfSQLite'))).size>0);
  return Date.now()-start;
}
async function resume(d,p){
  const b=await book(d),start=Date.now();
  await command(d,'open-record',{bookId:b.id});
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

async function storedDevice(d){
  return d.lib.evaluate(()=>chrome.storage.local.get('ornaCloudProgressV1').then(x=>x.ornaCloudProgressV1?.deviceId));
}
async function restart(d,{crash=false,page,deviceId,offline=false}={}){
  const before=await book(d);
  assert.equal(before?.progress?.page,page);
  const stopped=await d.stop(crash);
  const next=await launch(home);
  assert.notEqual(next.proc.pid,stopped.pid,'new browser PID required');
  assert.equal((await book(next))?.id,before.id,'same persisted record');
  assert.equal((await book(next))?.progress?.page,page,'persisted page must survive restart');
  if(production){
    assert.equal(await storedDevice(next),deviceId,'installation identity must survive restart');
    const account=await call(next,'swordlab-account',offline?'local-status':'status');
    assert.equal(account.state,'signed-in','persisted login must survive restart');
  }
  passed(crash?'forced browser exit and restart':'normal browser exit and restart',{page,previousPid:stopped.pid,newPid:next.proc.pid,offline});
  for(const tab of next.ctx.pages())if(tab.url().split('#')[0]===url)await tab.close();
  return next;
}

try{
  proxy=await createEdgeNetworkProxy();
  report.edge=execFileSync(executable,['--version'],{encoding:'utf8'}).trim();
  execFileSync(process.execPath,['scripts/build-installer-payload.mjs',payload],{stdio:'inherit'});
  const manifestPath=join(payload,'manifest.json'),manifest=JSON.parse(await readFile(manifestPath,'utf8'));
  report.version=manifest.version;
  if(production){
    // Equivalent to the user granting the optional SwordLab origin at login.
    // Only the disposable manifest grants it; all shipped JS/API URLs unchanged.
    manifest.host_permissions.push('https://swordlab.dev/*');
    await writeFile(manifestPath,JSON.stringify(manifest));
  }
  let d=await launch(home);
  if(production){
    session=await openProductionSession({email:process.env.ORNA_TEST_EMAIL,password:process.env.ORNA_TEST_PASSWORD,clientId:d.clientId});
    // Normal PKCE-issued per-runner credentials, no fake auth or page injection.
    await d.lib.evaluate(c=>chrome.storage.local.set({swordlabAccountCredential:c}),{token:session.token,expiresAt:session.expiresAt});
    report.account=digest(session.userId);
    const auth=await call(d,'swordlab-account','status');
    assert.equal(auth.state,'signed-in');assert.equal(auth.user.id,session.userId);
    const settings=await call(d,'orna-cloud','status');
    assert.equal(settings.state,'enabled');
    passed('production authenticated account and cloud enabled');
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
      // B delays its reverse navigation until A has had a chance to exit.
      // Assert the remote row is still revision 1 after the real process exits.
      const stopped=await d.stop();
      assert.equal((await getRemote()).revision,row.revision,'A must be offline before B updates');
      const reverse=await wait(async()=>{const r=await getRemote();return r?.page===3&&r.revision>row.revision&&r;},'B production reverse write',300000);
      assert.notEqual(reverse.device_id,row.device_id);
      report.reverse={page:reverse.page,revision:reverse.revision,deviceId:reverse.device_id};
      d=await launch(home);
      assert.notEqual(d.proc.pid,stopped.pid);
      assert.equal(await storedDevice(d),row.device_id);
      assert.equal((await call(d,'swordlab-account','status')).state,'signed-in');
      assert.equal((await book(d))?.id!==undefined,true);
      const restored=await resume(d,3);
      passed('A restores B page 3 from production',{resumeMs:restored.ms});
      passed('A restarts after B writes while A is stopped',{previousPid:stopped.pid,newPid:d.proc.pid,revision:reverse.revision});
      await restored.tab.close();
    }else{
      await tab.close();
      d=await restart(d,{page:7});
      const restored=await resume(d,7);
      await capture(d,7);
      d=await restart(d,{crash:true,page:7});
      const recovered=await resume(d,7);
      await capture(d,7);
      proxy.setOffline(true);
      await selectPage(d,recovered.tab,5);
      await capture(d,5);
      d=await restart(d,{page:5,offline:true});
      proxy.setOffline(false);
      await resume(d,5);
      passed('offline native reading survives restart',{page:5});
    }
  }else{
    const first=await wait(async()=>{const r=await getRemote();return r?.page===7&&r;},'A production write',300000);
    assert.equal(first.revision,1);
    report.first={page:first.page,revision:first.revision,deviceId:first.device_id};
    assert.equal(await book(d),undefined,'fresh profile must not have A record');
    await command(d,'enroll-link',{url,title:'Orna acceptance fixture'});
    const restored=await resume(d,7);
    passed('B restores A page 7 from production',{resumeMs:restored.ms});
    // Capture the restored baseline before deliberate backward navigation.
    await capture(d,7);
    await sleep(15000);
    await selectPage(d,restored.tab,3);
    const captureMs=await capture(d,3);
    await sync(d);
    const reverse=await wait(async()=>{const r=await getRemote();return r?.page===3&&r.revision>first.revision&&r;},'B production reverse write');
    assert.notEqual(reverse.device_id,first.device_id);
    report.reverse={page:reverse.page,revision:reverse.revision,deviceId:reverse.device_id};
    passed('B writes page 3 to production',{captureMs,revision:reverse.revision});
    await restored.tab.close();
    d=await restart(d,{page:3,deviceId:reverse.device_id});
    await resume(d,3);
    await capture(d,3);
    d=await restart(d,{crash:true,page:3,deviceId:reverse.device_id});
    const recovered=await resume(d,3);
    await capture(d,3);
    // Use a separate fixture identity for the offline write, so A's reverse
    // restore cannot race with it. No page state is shared through artifacts.
    await recovered.tab.close();
    url+='&restart=offline';
    const offlineKey=await recordKey(session.userId,{tracked:true,kind:'pdf',url});
    const remoteOffline=()=>session.pull(offlineKey);
    assert.equal(await remoteOffline(),null);
    const offlineTab=await d.ctx.newPage();
    await offlineTab.goto(url,{waitUntil:'domcontentloaded'});
    await wait(()=>viewerPage(d),'offline fixture reader');
    await selectPage(d,offlineTab,7);
    await command(d,'enroll-link',{url,title:'Offline restart fixture'});
    await capture(d,7);await sync(d);
    const initial=await wait(async()=>{const r=await remoteOffline();return r?.page===7&&r;},'offline fixture baseline');
    proxy.setOffline(true);
    await selectPage(d,offlineTab,5);
    await capture(d,5);
    assert.ok(['error','offline'].includes((await sync(d)).syncState),'browser cloud API must be unreachable');
    assert.equal((await remoteOffline()).revision,initial.revision);
    d=await restart(d,{page:5,deviceId:reverse.device_id,offline:true});
    assert.ok(['error','offline'].includes((await sync(d)).syncState));
    assert.equal((await remoteOffline()).page,7);
    proxy.setOffline(false);
    await sync(d);
    const retried=await wait(async()=>{const r=await remoteOffline();return r?.page===5&&r;},'offline page persisted to production after reconnect');
    assert.equal(retried.revision,initial.revision+1);
    assert.equal(retried.device_id,reverse.device_id);
    await resume(d,5);
    passed('offline native reading survives restart and reconnect',{page:5,revision:retried.revision});
  }
  report.result='passed';
}catch(e){
  // Never emit raw request headers, cookies, credentials or response bodies.
  report.error=e.message;throw e;
}finally{
  for(const d of devices.reverse())await d.stop().catch(()=>{});
  await proxy?.close();
  await session?.close();
  if(process.env.ORNA_EDGE_REPORT)await writeFile(process.env.ORNA_EDGE_REPORT,JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify(report,null,2));
  await rm(temp,{recursive:true,force:true});
}
