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
import {libraryKey} from '../src/cloud-library.mjs';
import {waitEdgeCDP,startEdgeWithRetry} from './edge-startup.mjs';
import {configureCloudFixtureOrigin} from './cloud-fixture-origin.mjs';
import {createReadingActivityFixture} from './reading-activity-http-fixture.mjs';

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
const activity=createReadingActivityFixture(),activityRequests=[];
const tokens=new Map([['a'.repeat(43),'A'],['b'.repeat(43),'B']]);
const refreshTokens=new Map([['r'.repeat(43),'A'],['s'.repeat(43),'B']]);
const blocked=device=>offline.has((device==='A'?'a':'b').repeat(43));
const userInfo={id:'u',name:'Fixture Reader',email:'reader@example.test'};
const catalog=new Map(),renewals=[],allowedProgressKeys=new Set();
let mode='orna_cloud',modeRevision=1,consented=false,localEnabled=false,catalogSequence=0,pdfAvailable=true;
const server=createServer(async(req,res)=>{
  const json=(body,status=200)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','access-control-allow-origin':'*','access-control-allow-headers':'authorization,content-type','access-control-allow-methods':'GET,POST,OPTIONS'});res.end(JSON.stringify(body));};
  try{
    if(req.url==='/book.pdf'){if(!pdfAvailable)return json({error:'unavailable'},503);res.writeHead(200,{'content-type':'application/pdf','content-length':fixture.length,'cache-control':'no-store'});return res.end(fixture);}
    if(req.method==='OPTIONS')return json({});
    const token=req.headers.authorization?.slice(7),device=tokens.get(token);
    if(req.url==='/api/orna/v1/account/refresh'){
      let raw='';for await(const chunk of req)raw+=chunk;
      const body=JSON.parse(raw),owner=refreshTokens.get(body.refresh_token);
      assert.ok(owner,'known fixture refresh token');
      renewals.push({device:owner,offline:blocked(owner),proposal:body.next_access_token});
      if(blocked(owner))return json({error:'unavailable'},503);
      assert.match(body.next_access_token,/^[A-Za-z0-9_-]{43}$/);
      assert.match(body.next_refresh_token,/^[A-Za-z0-9_-]{43}$/);
      for(const [old,device] of tokens)if(device===owner&&old!==body.next_access_token)tokens.delete(old);
      tokens.set(body.next_access_token,owner);
      refreshTokens.set(body.next_refresh_token,owner);
      return json({token_type:'Bearer',access_token:body.next_access_token,refresh_token:body.next_refresh_token,
        expires_at:Date.now()+3600000,device_id:'fixture-'+owner.toLowerCase(),user:userInfo});
    }
    apiRequests.push({path:req.url,authenticated:Boolean(device),device:device||null});
    if(!device)return json({error:'sign_in_required'},401);
    if(blocked(device))return json({error:'unavailable'},503);
    if(req.url==='/api/orna/v1/account/heartbeat'){
      assert.equal(req.method,'POST');
      let raw='';for await(const chunk of req)raw+=chunk;
      assert.deepEqual(JSON.parse(raw),{});
      return json({enabled:true});
    }
    if(req.url==='/api/orna/v1/settings')return json({user_id:'u',sync_mode:mode,updated_at:modeRevision,sync_local_pdfs:localEnabled,store_online_pdfs:false});
    // Reading Activity has its own account-level contract: authenticate and
    // enforce offline behavior above, but never gate it on PDF/catalog mode.
    if(req.url==='/api/orna/v1/reading-activity/sync'){
      assert.equal(req.method,'POST');
      let raw='';for await(const chunk of req){raw+=chunk;assert.ok(raw.length<=8192,'bounded activity request');}
      const result=activity.sync(JSON.parse(raw));
      activityRequests.push({device,mode});
      return json(result);
    }
    if(mode!=='orna_cloud')return json({error:'sync_mode_inactive'},409);
    // PDF bytes/cover storage is outside this local contract fixture.
    if(req.url.startsWith('/api/orna/v1/pdf-metadata/')||req.url.startsWith('/api/orna/v1/pdf/'))return json({error:'unavailable'},503);
    let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>192*1024)throw Error('oversize');}
    const body=JSON.parse(raw);
    if(req.url==='/api/orna/v1/library/consent'){
      assert.deepEqual(body,{version:1});consented=true;return json({version:1});
    }
    if(req.url==='/api/orna/v1/library/list'){
      if(!consented)return json({error:'library_consent_required'},403);
      const pending=[...catalog.values()].filter(r=>r.sequence>body.after).sort((a,b)=>a.sequence-b.sequence);
      const records=pending.slice(0,20);
      return json({records,next_cursor:records.at(-1)?.sequence??body.after,has_more:pending.length>20});
    }
    if(req.url==='/api/orna/v1/library/push'){
      assert.ok(consented);
      const results=[];
      for(const c of body.changes){
        const old=catalog.get(c.key);
        if(c.payload)assert.equal(c.key,await libraryKey('u',c.payload));
        const same=old?.mutation_id===c.mutation_id&&old.revision===c.base_revision+1;
        if(same){assert.deepEqual(old.payload,c.payload);assert.equal(old.deleted_at,c.deleted_at);
          results.push({key:c.key,status:'applied',record:old});continue;}
        const stale=old?.payload===null&&old.deleted_at!==undefined&&
          (c.payload?c.payload.kind!=='record'||c.payload.created_at<=old.deleted_at:!(c.deleted_at>old.deleted_at));
        const oldDelete=c.payload===null&&c.deleted_at!==undefined&&old?.payload?.kind==='record'&&old.payload.created_at>c.deleted_at;
        if((old?.revision||0)!==c.base_revision||(!old&&!c.payload)||stale||oldDelete){
          results.push({key:c.key,status:'conflict',record:old||null});continue;
        }
        const row={key:c.key,payload:c.payload,revision:c.base_revision+1,sequence:++catalogSequence,mutation_id:c.mutation_id,
          updated_at:Date.now(),field_times:c.field_times??null,...(c.deleted_at!==undefined?{deleted_at:c.deleted_at}:{})};
        catalog.set(c.key,row);results.push({key:c.key,status:'applied',record:row});
        if(c.payload?.source==='local_pdf')allowedProgressKeys.add(await recordKey('u',{tracked:true,kind:'pdf',type:'local',cloudLocalId:c.payload.local_id}));
      }
      return json({results});
    }
    if(req.url==='/api/orna/v1/progress/pull'){
      assert.deepEqual(Object.keys(body),['keys']);
      assert.ok(body.keys.length>=1&&body.keys.length<=20&&body.keys.every(k=>allowedProgressKeys.has(k)));
      return json({records:body.keys.map(k=>rows.get(k)).filter(Boolean)});
    }
    assert.equal(req.url,'/api/orna/v1/progress/push');
    assert.deepEqual(Object.keys(body),['changes']);
    assert.ok(body.changes.length>=1&&body.changes.length<=20);
    const results=body.changes.map(c=>{
      assert.deepEqual(Object.keys(c).sort(),['base_revision','device_id','key','mutation_id','operation_at','page']);
      assert.ok(Number.isSafeInteger(c.operation_at)&&c.operation_at>0);
      assert.ok(allowedProgressKeys.has(c.key),'only eligible saved PDFs may be synchronized');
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
allowedProgressKeys.add(key);
let devices=[];
async function launch(home,token,{restore=false}={}){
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
  const ext=await wait(async()=>(await d.send('Target.getTargets')).targetInfos.find(t=>t.type==='service_worker'&&t.url.endsWith('/src/background.js')),'extension worker');
  d.ctx=d.browser.contexts()[0];d.lib=await d.ctx.newPage();
  d.token=token;
  if(restore){
    // A real process restart, no login injection, no library refresh or
    // reader reopening. The privacy page is only a read-only observation port.
    await d.lib.goto('chrome-extension://'+new URL(ext.url).host+'/src/privacy.html');
    await waitForAsync(d.lib,async()=>(await chrome.runtime.sendMessage({namespace:'orna-schema',type:'ready'})).ok);
    return d;
  }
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
// A manual sync can join an automatic batch already using the previous
// settings revision. A 409 mode-changed is a legitimate transient outcome,
// not the final disabled state. Require a successful subsequent observation
// of the authoritative mode; never accept mode-changed as a passing result.
async function syncMode(d,expectedMode){
  const expectedState=expectedMode==='off'?'disabled':'enabled';
  let last;
  return wait(async()=>{
    last=await sync(d);
    return last.state===expectedState&&last.mode===expectedMode&&last.syncState!=='error'&&last;
  },'authoritative cloud mode '+expectedMode,60000).catch(error=>{
    throw Error(error.message+' last '+JSON.stringify(last));
  });
}
const book=(d,source=url)=>d.lib.evaluate(url=>import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(store=>store.list()).then(x=>x.books.find(b=>b.url===url)),source);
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
  let A=await launch(homes[0],'a'.repeat(43));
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
  pdfAvailable=false; // the already-loaded native document must remain readable
  const next=await turn(A,aAgain.tab,6500,p=>p>competing);
  await capture(A,next);
  assert.equal((await sync(A)).syncState,'error');
  assert.equal(rows.get(key).page,competing);
  assert.equal((await book(A)).progress.page,next);
  const localOperation=(await book(A)).progress.operationAt;
  assert.ok(localOperation>remoteOperation,'later observed reading operation');
  // Finish with a backward turn while the document remains loaded.
  const finalPage=await turn(A,aAgain.tab,-3500,p=>p<next);
  await capture(A,finalPage);
  const finalOperation=(await book(A)).progress.operationAt;
  assert.ok(finalOperation>localOperation);
  await aAgain.tab.close();
  await A.lib.evaluate(async()=>{
    const {swordlabAccountCredential:c}=await chrome.storage.local.get('swordlabAccountCredential');
    await chrome.storage.local.set({swordlabAccountCredential:{...c,expiresAt:0}});
  });
  await A.stop();
  A=await launch(homes[0],'a'.repeat(43),{restore:true});
  assert.equal((await book(A)).progress.page,finalPage,'offline restart must retain the last reading action');
  assert.equal((await book(A)).progress.operationAt,finalOperation);
  assert.ok(!A.ctx.pages().some(t=>t.url().startsWith(url)),'no open PDF at reconnect');
  await wait(()=>renewals.some(r=>r.device==='A'&&r.offline),'expired credential attempted renewal while offline',70000);
  const offlineCredential=await A.lib.evaluate(()=>chrome.storage.local.get('swordlabAccountCredential').then(x=>x.swordlabAccountCredential));
  assert.equal(offlineCredential.user.id,'u');assert.equal(offlineCredential.expiresAt,0);
  const proposal=offlineCredential.renewal.next_access_token;
  offline.delete(A.token);pdfAvailable=true;
  // No manual sync/status/refresh calls: only observe durable local state
  // and the server. Production alarms must renew and reconcile both devices.
  await wait(()=>renewals.some(r=>r.device==='A'&&!r.offline&&r.proposal===proposal),'automatic credential renewal',90000);
  await wait(()=>rows.get(key)?.page===finalPage&&rows.get(key)?.operation_at===finalOperation,'automatic upload after restart',160000);
  const renewed=await A.lib.evaluate(()=>chrome.storage.local.get('swordlabAccountCredential').then(x=>x.swordlabAccountCredential));
  assert.equal(renewed.token,proposal);assert.equal(renewed.renewal,undefined);
  await wait(async()=>(await book(B))?.progress?.operationAt===finalOperation&&(await book(B))?.progress?.page===finalPage,'automatic remote-device pull',160000);
  assert.equal((await book(A)).progress.page,finalPage);
  passed('offline Edge restart, expired credential, durable renewal replay and automatic two-device sync',{page:finalPage});

  await command(B,'refresh-native-progress');await sync(B);
  await A.lib.goto(new URL('/src/library.html',A.lib.url()).href);
  await A.lib.waitForSelector('#category-filter .category-trigger');
  assert.equal(rows.get(key).page,finalPage,'idle B cannot overwrite A');
  passed('API outage, later offline reading wins concurrent revision and idle stale snapshot guard',{page:finalPage,competing});
  mode='off';modeRevision++;
  await syncMode(A,'off');
  await syncMode(B,'off');
  assert.equal(rows.get(key).page,finalPage);
  const offStart=apiRequests.length;
  await wait(()=>apiRequests.slice(offStart).some(r=>r.path==='/api/orna/v1/account/heartbeat'&&r.authenticated&&r.device==='A'),'authenticated heartbeat while Cloud Sync is Off',90000);
  assert.equal(rows.get(key).page,finalPage,'heartbeat cannot mutate reading progress');
  passed('authenticated online lease heartbeat is independent of Cloud Sync');
  passed('disabled mode preserves remote record');
  mode='orna_cloud';modeRevision++;
  await syncMode(A,'orna_cloud');
  await syncMode(B,'orna_cloud');
  const local=join(temp,'local-only.pdf');
  await writeFile(local,fixture);
  const localUrl=pathToFileURL(local).href;
  await command(A,'enroll-link',{url:localUrl,title:'Local only'});
  await sync(A);
  assert.equal(rows.size,1);
  passed('local PDF excluded from progress before opt-in');

  // Same-account catalogs start with overlapping and independent additions.
  // No records or operation timestamps are seeded into browser storage.
  const aUrl=origin+'/article-a',sharedUrl=origin+'/shared',cUrl=origin+'/article-c';
  offline.add(A.token);offline.add(B.token);
  const created=await command(A,'create-category-and-enroll',{url:aUrl,title:'A only',name:'Offline category'});
  await command(A,'enroll-link',{url:sharedUrl,title:'Shared A'});
  await command(B,'enroll-link',{url:sharedUrl,title:'Shared B'});
  await command(B,'enroll-link',{url:cUrl,title:'B only'});
  offline.delete(A.token);
  await call(A,'orna-cloud','consent');
  await sync(A);
  offline.delete(B.token);
  await sync(B);await sync(A);
  const allRecords=d=>d.lib.evaluate(()=>import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(store=>store.list(['shelves'])));
  const expectedUrls=[url,localUrl,aUrl,sharedUrl,cUrl].sort();
  for(const d of [A,B]){
    const list=await wait(async()=>{const list=await allRecords(d);return list.books.length===expectedUrls.length&&list;},'complete same-account union',160000);
    assert.deepEqual(list.books.map(b=>b.url).sort(),expectedUrls);
    assert.ok(list.shelves.some(c=>c.name==='Offline category'));
    assert.equal(list.books.find(b=>b.url===aUrl).shelfId,created.category.id);
  }
  passed('same-account offline union, canonical URL deduplication, category and local PDF metadata');

  // Delete while offline, concurrent cloud rename, then let the real
  // scheduled fallback reconcile. No manual sync after reconnect.
  offline.add(A.token);
  const deletedBook=await book(A,aUrl);
  await command(A,'remove-book',{bookId:deletedBook.id});
  const state=await A.lib.evaluate(()=>import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.storage()).then(x=>x.get('ornaCloudLibraryV1')));
  const deletedKey=await libraryKey('u',{kind:'record',source:'web',url:aUrl});
  const deletion=state.ornaCloudLibraryV1.deletes[deletedKey];
  assert.ok(deletion?.deleted_at>0);
  await command(B,'rename-record',{bookId:(await book(B,aUrl)).id,title:'Concurrent cloud edit'});
  await wait(()=>catalog.get(deletedKey)?.payload?.title==='Concurrent cloud edit','competing catalog edit');
  assert.equal(await book(A,aUrl),undefined);
  offline.delete(A.token);
  await wait(()=>catalog.get(deletedKey)?.payload===null&&catalog.get(deletedKey)?.deleted_at===deletion.deleted_at,'automatic rebased delete',160000);
  await wait(async()=>!(await book(B,aUrl)),'other device observes tombstone',160000);
  assert.equal(await book(A,aUrl),undefined);
  passed('offline deletion survives concurrent remote edit and automatically converges');

  // An eligible local PDF remains in the browser's native reader. Its
  // original path and UUID have already been transferred by catalog sync.
  // The fixture tests progress, not R2 PDF bytes or thumbnail transfer.
  localEnabled=true;modeRevision++;
  await sync(A);await sync(B);
  const localBook=await book(A,localUrl),localKey=await recordKey('u',localBook);
  assert.ok(localKey&&allowedProgressKeys.has(localKey));
  offline.add(A.token);
  const localTab=await A.ctx.newPage();await localTab.goto(localUrl,{waitUntil:'domcontentloaded'});
  await wait(()=>viewerPage(A),'local PDF native reader');
  const localForward=await turn(A,localTab,6800,p=>p>=5&&p<18);
  await capture(A,localForward,localUrl);
  const localBack=await turn(A,localTab,-3500,p=>p<localForward);
  await capture(A,localBack,localUrl);
  const localPdfOperation=(await book(A,localUrl)).progress.operationAt;
  await localTab.close();
  assert.ok(!rows.has(localKey),'offline local pages must not reach the server');
  offline.delete(A.token);
  await wait(()=>rows.get(localKey)?.page===localBack&&rows.get(localKey)?.operation_at===localPdfOperation,'automatic local PDF upload',160000);
  await wait(async()=>(await book(B,localUrl))?.progress?.page===localBack,'automatic local PDF remote pull',160000);
  passed('eligible native local PDF forward/backward offline reading and automatic remote convergence',{page:localBack});
  // Off is a pause of the same consented account catalog, not a reset.
  mode='off';modeRevision++;
  await syncMode(A,'off');
  await syncMode(B,'off');
  const pausedCatalog=JSON.stringify([...catalog]);
  const pausedProgress=JSON.stringify([...rows]);
  const pausedUrl=origin+'/while-paused';
  await command(A,'enroll-link',{url:pausedUrl,title:'Added while paused'});
  await command(A,'rename-record',{bookId:(await book(A,sharedUrl)).id,title:'Renamed while paused'});
  await command(A,'remove-book',{bookId:(await book(A,cUrl)).id});
  // Exercise a real local PDF page observation while Cloud Sync is Off.
  const pausedReader=await resume(A,finalPage);
  const pausedPage=await turn(A,pausedReader.tab,finalPage>10?-3500:3500,p=>p!==finalPage);
  await capture(A,pausedPage);
  const pausedOperation=(await book(A)).progress.operationAt;
  await pausedReader.tab.close();
  assert.equal((await sync(A)).state,'disabled');
  // The manual refresh schedules the independently authenticated activity
  // endpoint even while ordinary catalog/progress synchronization is Off.
  await wait(()=>activityRequests.some(request=>request.device==='A'&&request.mode==='off'),'Reading Activity sync while Cloud Sync is Off',45000);
  passed('signed-in Reading Activity remains available with Cloud Sync Off');
  assert.equal(JSON.stringify([...catalog]),pausedCatalog);
  assert.equal(JSON.stringify([...rows]),pausedProgress);
  assert.equal(await book(A,cUrl),undefined);
  assert.ok(await book(B,cUrl));
  mode='orna_cloud';modeRevision++;
  await syncMode(A,'orna_cloud');await syncMode(B,'orna_cloud');
  await wait(async()=>{
    const [added,renamed,removed,read]=await Promise.all([book(B,pausedUrl),book(B,sharedUrl),book(B,cUrl),book(B)]);
    return added?.title==='Added while paused'&&renamed?.title==='Renamed while paused'&&!removed&&read?.progress?.page===pausedPage;
  },'paused changes reconcile after re-enable',160000);
  assert.equal(rows.get(key).operation_at,pausedOperation);
  assert.equal((await book(B)).progress.operationAt,pausedOperation);
  passed('Off retains remote catalog and progress; local additions, edits, deletes and native reading reconcile on resume',{page:pausedPage});
  assert.equal(errors.length,0,errors.join('; '));
  const ids=new Set(mutations.map(m=>m.device_id));
  assert.equal(ids.size,2,'independent device IDs');
  passed('strict progress request schema, local PDF opt-in and separate device identities',{mutations:mutations.length});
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
