import {waitForAsync} from './browser-wait.mjs';
import {setFixtureCredential} from './browser-fixture-login.mjs';
// Real Edge, independent browser profiles and actual native PDF writer.
// Only the disposable test payload's API URL/host permission are changed;
// no production credentials, no SQLite fixtures/writes, no source checkout edits.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {createServer} from 'node:http';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtemp,mkdir,readFile,writeFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {recordKey} from '../src/cloud-progress.mjs';
import {waitEdgeCDP,startEdgeWithRetry} from './edge-startup.mjs';
import {configureCloudFixtureOrigin} from './cloud-fixture-origin.mjs';

const executable=process.env.ORNA_EDGE_EXECUTABLE||'/usr/bin/microsoft-edge-stable';
const homes=[process.env.ORNA_EDGE_HOME_A,process.env.ORNA_EDGE_HOME_B];
assert.ok(homes.every(h=>h&&/^\/home\/orna-ci-[ab]$/.test(h))&&homes[0]!==homes[1],
  'Use two disposable /home/orna-ci-a and /home/orna-ci-b directories');
const temp=await mkdtemp(join(tmpdir(),'orna-edge-cloud-'));
const payload=join(temp,'extension');
const report={scope:'real Edge native reader; two isolated profiles on one GitHub Linux runner; local HTTP CAS contract server',version:null,edge:null,cases:[],result:'failed'};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const wait=async(fn,label,ms=45000)=>{
  const end=Date.now()+ms;let last;
  while(Date.now()<end){try{const v=await fn();if(v)return v;}catch(e){last=e.message;}await sleep(500);}
  throw Error('Timed out: '+label+(last?' ('+last+')':''));
};
function passed(name,details={}){report.cases.push({name,result:'pass',...details});console.log('PASS',name,JSON.stringify(details));}
function pdf(){
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],kids=[];
  for(let n=1;n<=20;n++){
    const page=objects.length+1;kids.push(page+' 0 R');
    const stream='BT /F1 28 Tf 80 700 Td (Orna CI page '+n+') Tj ET';
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents '+(page+1)+' 0 R >>','<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream');
  }
  objects[1]='<< /Type /Pages /Count 20 /Kids ['+kids.join(' ')+'] >>';
  let content='%PDF-1.4\n';const offsets=[];
  for(const [i,o] of objects.entries()){offsets.push(content.length);content+=(i+1)+' 0 obj\n'+o+'\nendobj\n';}
  const pos=content.length;content+='xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n'+offsets.map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+pos+'\n%%EOF\n';
  return Buffer.from(content);
}
const fixture=pdf(), rows=new Map(), mutations=[], errors=[], offline=new Set(), apiRequests=[];
const tokens=new Map([['a'.repeat(43),'u'],['b'.repeat(43),'u']]);
let mode='orna_cloud',modeRevision=1;
const server=createServer(async(req,res)=>{
  const json=(body,status=200)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','access-control-allow-origin':'*','access-control-allow-headers':'authorization,content-type','access-control-allow-methods':'GET,POST,OPTIONS'});res.end(JSON.stringify(body));};
  try{
    if(req.url==='/book.pdf'){res.writeHead(200,{'content-type':'application/pdf','content-length':fixture.length,'cache-control':'no-store'});return res.end(fixture);}
    if(req.method==='OPTIONS')return json({});
    const token=req.headers.authorization?.slice(7),user=tokens.get(token);
    apiRequests.push({path:req.url,authenticated:Boolean(user),device:token==='a'.repeat(43)?'A':token==='b'.repeat(43)?'B':null});
    if(!user)return json({error:'sign_in_required'},401);
    if(offline.has(token))return json({error:'unavailable'},503);
    if(req.url==='/api/orna/v1/settings')return json({user_id:user,sync_mode:mode,updated_at:modeRevision});
    if(mode!=='orna_cloud')return json({error:'sync_mode_inactive'},409);
    let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>16384)throw Error('oversize');}
    const body=JSON.parse(raw);
    if(req.url==='/api/orna/v1/library/list')return json({error:'library_consent_required'},403);
    if(req.url==='/api/orna/v1/progress/pull'){
      assert.deepEqual(Object.keys(body),['keys']);
      assert.ok(body.keys.length>=1&&body.keys.length<=20&&body.keys.every(k=>k===key));
      return json({records:body.keys.map(k=>rows.get(k)).filter(Boolean)});
    }
    assert.equal(req.url,'/api/orna/v1/progress/push');
    assert.deepEqual(Object.keys(body),['changes']);
    assert.ok(body.changes.length>=1&&body.changes.length<=20);
    const results=body.changes.map(c=>{
      assert.deepEqual(Object.keys(c).sort(),['base_revision','device_id','key','mutation_id','operation_at','page']);
      assert.ok(Number.isSafeInteger(c.operation_at)&&c.operation_at>0);
      assert.equal(c.key,key,'only the saved online PDF may be synchronized');
      assert.ok(Number.isSafeInteger(c.page)&&c.page>0);
      let r=rows.get(c.key);
      if((r?.revision||0)===c.base_revision&&r?.mutation_id!==c.mutation_id&&(!r?.operation_at||c.operation_at>r.operation_at)){
        r={key:c.key,page:c.page,revision:c.base_revision+1,device_id:c.device_id,mutation_id:c.mutation_id,updated_at:Date.now(),operation_at:c.operation_at};
        rows.set(c.key,r);mutations.push(r);
      }
      return {key:c.key,status:r?.mutation_id===c.mutation_id&&r.revision===c.base_revision+1&&r.operation_at===c.operation_at&&r.page===c.page&&r.device_id===c.device_id?'applied':'conflict',record:r};
    });
    return json({results});
  }catch(e){errors.push(e.message);return json({error:'contract_violation'},500);}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const origin='http://127.0.0.1:'+server.address().port,url=origin+'/book.pdf';
const key=await recordKey('u',{tracked:true,kind:'pdf',url});
let devices=[];
async function launch(home,token){
  const profile=join(home,'.config','microsoft-edge');
  await mkdir(profile,{recursive:true});
  // A retry is limited to browser startup, before credentials, PDF state,
  // or any acceptance assertion. Keep the standard profile for discovery.
  const {device:d,info:{port,info}}=await startEdgeWithRetry(async()=>{
    await rm(join(profile,'DevToolsActivePort'),{force:true});
    const proc=spawn(executable,['--headless=new','--no-sandbox','--remote-debugging-port=0','--user-data-dir='+profile,'--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-component-update','--disable-dev-shm-usage','--renderer-process-limit=4','--load-extension='+payload,'--window-size=1200,850','about:blank'],{env:{...process.env,HOME:home},stdio:['ignore','ignore','pipe']});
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
  const ext=await wait(async()=>(await d.send('Target.getTargets')).targetInfos.find(t=>t.type==='service_worker'&&t.url.endsWith('/src/background.js')),'extension worker');
  d.ctx=d.browser.contexts()[0];d.lib=await d.ctx.newPage();
  await d.lib.goto('chrome-extension://'+new URL(ext.url).host+'/src/welcome.html');
  await waitForAsync(d.lib,async()=>(await chrome.storage.local.get('welcomeIntroduced')).welcomeIntroduced===true);
  await d.lib.evaluate(()=>chrome.storage.local.set({welcomeAuthorizationPending:false}));
  await d.lib.goto('chrome-extension://'+new URL(ext.url).host+'/src/library.html');
  await d.lib.waitForSelector('#category-filter .category-trigger');
  assert.equal(await d.lib.evaluate(()=>chrome.extension.isAllowedFileSchemeAccess()),true,'file URL access required');
  // Test identity only. Do not inject or mutate any reading progress.
  d.lib=await setFixtureCredential(d.lib,{token,expiresAt:Date.now()+3600000,refreshToken:(token[0]==='a'?'r':'s').repeat(43),deviceId:'fixture-'+token[0],scope:'device:fixture-'+token[0],user:{id:'u',name:'Fixture Reader',email:'reader@example.test'}});
  d.token=token;
  // The fixture injects credentials instead of running the interactive
  // sign-in callback. Initialize settings through the real settings API,
  // exactly as the account lifecycle does. Do not pre-pull PDF progress:
  // the subsequent Continue reading must perform its own fresh pull.
  let lastStatus;
  const status=await wait(async()=>{
    lastStatus=await call(d,'orna-cloud','status');
    return lastStatus.state==='enabled'&&lastStatus.syncState!=='syncing'&&lastStatus;
  },'fixture account settings ready',45000).catch(error=>{
    console.error('SETTINGS_DIAGNOSTIC',JSON.stringify({status:lastStatus,requests:apiRequests.slice(-20),contractErrors:errors}));
    throw error;
  });
  assert.equal(status.state,'enabled','fixture account settings must be ready');
  assert.equal(status.mode,'orna_cloud');
  return d;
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
const book=d=>d.lib.evaluate(url=>import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(store=>store.list()).then(x=>x.books.find(b=>b.url===url)),url);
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
  const b=await book(d),start=performance.now();
  const opened=await command(d,'open-record',{bookId:b.id});
  const commandMs=performance.now()-start;
  let tab;
  try{tab=await wait(()=>d.ctx.pages().find(t=>t.url()===url+'#page='+p),'resume URL p'+p);}
  catch(error){
    console.log('RESUME_DIAGNOSTICS',JSON.stringify({expectedPage:p,actualPage:(await book(d))?.progress?.page,timings:opened.timings,urls:d.ctx.pages().map(t=>t.url())}));
    throw error;
  }
  await wait(async()=>await viewerPage(d)===p,'actual Edge reader restored p'+p);
  return {tab,ms:Math.round(performance.now()-start),commandMs:Math.round(commandMs),timings:opened.timings};
}
try{
  report.edge=execFileSync(executable,['--version'],{encoding:'utf8'}).trim();
  execFileSync(process.execPath,['scripts/build-extension-payload.mjs',payload,'--upgrade-fixture'],{stdio:'inherit'});
  const manifestPath=join(payload,'manifest.json'),manifest=JSON.parse(await readFile(manifestPath,'utf8'));
  report.version=manifest.version;
  manifest.host_permissions.push('http://127.0.0.1/*');
  await writeFile(manifestPath,JSON.stringify(manifest));
  await configureCloudFixtureOrigin(payload,origin);
  const A=await launch(homes[0],'a'.repeat(43));
  const aTab=await A.ctx.newPage();await aTab.goto(url,{waitUntil:'domcontentloaded'});
  await wait(()=>viewerPage(A),'A native reader');
  const first=await turn(A,aTab,6800,p=>p>=5&&p<18);
  await command(A,'enroll-link',{url,title:'Orna CI fixture'});
  const captureMs=await capture(A,first),syncStart=Date.now();
  assert.equal((await sync(A)).syncState,'success');
  await wait(()=>rows.get(key)?.page===first,'A cloud upload');
  passed('A actual native capture and cloud upload',{page:first,captureMs,syncMs:Date.now()-syncStart});
  await aTab.close();
  const B=await launch(homes[1],'b'.repeat(43));
  await command(B,'enroll-link',{url,title:'Same fixture'});
  const restored=await resume(B,first);
  passed('B actual native reader resumes A page',{page:first,resumeMs:restored.ms,commandMs:restored.commandMs,timings:restored.timings});
  const lower=await turn(B,restored.tab,-4800,p=>p<first);
  const reverseMs=await capture(B,lower);
  await sync(B);await wait(()=>rows.get(key)?.page===lower,'B backward upload');
  const aAgain=await resume(A,lower);
  passed('backward reading converges across devices',{page:lower,captureMs:reverseMs,resumeMs:aAgain.ms,commandMs:aAgain.commandMs,timings:aAgain.timings});
  // While A cannot reach the API, B publishes another observed page.
  // A's later native observation must survive that revision on reconnect.
  offline.add(A.token);
  const competing=await turn(B,restored.tab,2000,p=>p>lower);
  await capture(B,competing);
  await sync(B);await wait(()=>rows.get(key)?.page===competing,'B competing cloud upload');
  const remoteOperation=rows.get(key).operation_at;
  await restored.tab.close();
  const next=await turn(A,aAgain.tab,6500,p=>p>competing);
  await capture(A,next);
  assert.equal((await sync(A)).syncState,'error');
  assert.equal(rows.get(key).page,competing);
  assert.equal((await book(A)).progress.page,next);
  const localOperation=(await book(A)).progress.operationAt;
  assert.ok(localOperation>remoteOperation,'later observed reading operation');
  offline.delete(A.token);await sync(A);
  await wait(()=>rows.get(key)?.page===next,'retry after API outage');
  assert.equal(rows.get(key).operation_at,localOperation);
  await sync(B);
  assert.equal((await book(B)).progress.page,next);
  await command(B,'refresh-native-progress');await sync(B);
  assert.equal(rows.get(key).page,next,'idle B cannot overwrite A');
  passed('API outage, later offline reading wins concurrent revision and idle stale snapshot guard',{page:next,competing});
  mode='off';modeRevision++;
  assert.equal((await sync(A)).state,'disabled');
  assert.equal((await sync(B)).state,'disabled');
  assert.equal(rows.get(key).page,next);
  passed('disabled mode preserves remote record');
  mode='orna_cloud';modeRevision++;
  const local=join(temp,'local-only.pdf');
  await writeFile(local,fixture);
  await command(A,'enroll-link',{url:pathToFileURL(local).href,title:'Local only'});
  await sync(A);
  assert.equal(rows.size,1);
  assert.equal(errors.length,0,errors.join('; '));
  const ids=new Set(mutations.map(m=>m.device_id));
  assert.equal(ids.size,2,'independent device IDs');
  passed('strict progress request schema, local PDF exclusion and separate device identities',{mutations:mutations.length});
  report.result='passed';
}catch(e){
  report.error=e.message;throw e;
}finally{
  for(const d of devices.reverse())await d.stop().catch(()=>{});
  await new Promise(r=>server.close(r));
  if(process.env.ORNA_EDGE_REPORT)await writeFile(process.env.ORNA_EDGE_REPORT,JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify(report,null,2));
  await rm(temp,{recursive:true,force:true});
}
