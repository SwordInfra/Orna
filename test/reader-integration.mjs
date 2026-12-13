// Exercise the actual Orna payload, worker, account settings and MIME reader in
// real branded browsers. The temporary fixture points the account API at a
// local contract server; no production credentials or standalone reader.
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {mkdtemp,rm,readFile,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {fixturePdf} from './native-pdf-fixture.mjs';
import {configureCloudFixtureOrigin} from './cloud-fixture-origin.mjs';

const executable=process.env.ORNA_READER_BROWSER;
assert.ok(executable);
const version=execFileSync(executable,['--version'],{encoding:'utf8'});
assert.match(version,/^(Google Chrome|Microsoft Edge)/);
const edge=version.startsWith('Microsoft Edge');
const root=await mkdtemp(join(tmpdir(),'orna-reader-integration-'));
const payload=join(root,'extension');
const pdf=fixturePdf('Orna Reader');
const user={id:'reader-fixture',name:'Fixture Reader',email:'reader@example.test'};
const token='a'.repeat(43);
let preference=edge,eligible=true,settingsRequests=0;
const server=createServer((req,res)=>{
  const json=(value,status=200)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','access-control-allow-origin':'*','access-control-allow-headers':'authorization,content-type'});res.end(JSON.stringify(value));};
  if(req.method==='OPTIONS')return json({});
  if(req.url.startsWith('/book.pdf')){res.writeHead(200,{'content-type':'application/pdf','content-length':pdf.length,'cache-control':'no-store'});return res.end(pdf);}
  if(req.headers.authorization!=='Bearer '+token)return json({error:'sign_in_required'},401);
  if(req.url==='/api/orna/v1/settings'){
    settingsRequests++;
    return json({user_id:user.id,sync_mode:'off',updated_at:1,sync_local_pdfs:false,store_online_pdfs:false,reader_enabled:preference,reader_entitled_until:eligible?Date.now()+3600000:null});
  }
  if(req.url==='/api/orna/v1/account/me')return json({user});
  if(req.url==='/api/orna/v1/account/heartbeat')return json({enabled:true});
  return json({error:'fixture_only'},404);
});
let proc,send;
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port,url=origin+'/book.pdf';
  execFileSync(process.execPath,['scripts/build-extension-payload.mjs',payload,'--upgrade-fixture'],{stdio:'inherit'});
  await configureCloudFixtureOrigin(payload,origin);
  const manifestPath=join(payload,'manifest.json');
  const manifest=JSON.parse(await readFile(manifestPath,'utf8'));
  manifest.host_permissions.push('http://127.0.0.1/*');
  await writeFile(manifestPath,JSON.stringify(manifest));
  proc=spawn(executable,['--ozone-platform=x11','--no-sandbox','--disable-dev-shm-usage','--no-first-run','--no-default-browser-check','--remote-debugging-pipe','--enable-unsafe-extension-debugging','--user-data-dir='+join(root,'profile'),'--window-size=1280,900','about:blank'],{stdio:['ignore','ignore','pipe','pipe','pipe']});
  let id=0,buffer='',stderr='';const pending=new Map();
  proc.stderr.on('data',b=>stderr=(stderr+b).slice(-3000));
  proc.stdio[4].setEncoding('utf8');
  proc.stdio[4].on('data',data=>{
    buffer+=data;let end;
    while((end=buffer.indexOf('\0'))>=0){
      const raw=buffer.slice(0,end);buffer=buffer.slice(end+1);if(!raw)continue;
      const m=JSON.parse(raw),p=pending.get(m.id);if(p){clearTimeout(p.timer);pending.delete(m.id);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);}
    }
  });
  proc.on('exit',()=>{for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('Browser exited: '+stderr));}pending.clear();});
  proc.stdio[3].on('error',()=>{});
  send=(method,params={},sessionId)=>new Promise((resolve,reject)=>{
    const n=++id,timer=setTimeout(()=>{pending.delete(n);reject(Error('Timeout '+method+' '+stderr));},method==='Browser.getVersion'?60000:15000);
    pending.set(n,{resolve,reject,timer});proc.stdio[3].write(JSON.stringify({id:n,method,params,...(sessionId?{sessionId}:{})})+'\0');
  });
  async function wait(fn,label,ms=45000){
    const end=Date.now()+ms;let last;
    while(Date.now()<end){try{const result=await fn();if(result)return result;}catch(e){last=e.message;}await sleep(200);}
    throw Error('Timed out '+label+' '+(last??'')+' targets '+JSON.stringify((await send('Target.getTargets',{filter:[{}]})).targetInfos.map(t=>({url:t.url,type:t.type}))));
  }
  async function attach(targetId){
    const {sessionId}=await send('Target.attachToTarget',{targetId,flatten:true});
    return async expression=>{
      const r=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},sessionId);
      if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description??r.exceptionDetails.text);
      return r.result.value;
    };
  }
  await send('Browser.getVersion');
  const extension=await send('Extensions.loadUnpacked',{path:payload});
  const control=await send('Target.createTarget',{url:'chrome-extension://'+extension.id+'/src/privacy.html'});
  const ctl=await attach(control.targetId);
  await wait(()=>ctl("chrome.runtime.sendMessage({namespace:'orna-schema',type:'ready'}).then(x=>x.ok)"),'schema ready');
  const handler=()=>ctl("(chrome.mimeHandler??globalThis.browser?.mimeHandler).getMimeHandlerOptions('application/pdf').then(x=>x.enabled)");
  assert.equal(await handler(),false,'guest native by default');
  await ctl("chrome.storage.local.set({swordlabAccountCredential:"+JSON.stringify({token,expiresAt:Date.now()+3600000,refreshToken:'r'.repeat(43),deviceId:'reader-fixture-device',scope:'device:reader-fixture-device',user})+"})");
  await wait(async()=>{await ctl("import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.send({namespace:'orna-cloud',type:'status'}))");return await handler();},'eligible MIME registration');
  assert.ok(settingsRequests>0,'must obtain authoritative settings through the normal route');
  const enroll=await ctl("import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.send({namespace:'weblibrary',type:'enroll-link',url:"+JSON.stringify(url)+",title:'Fixture PDF',shelfId:'reading'}))");
  assert.equal(enroll.ok,true,JSON.stringify(enroll));
  await send('Target.createTarget',{url:url+'#page=7'});
  const target=await wait(async()=>(await send('Target.getTargets',{filter:[{}]})).targetInfos.find(t=>t.url.includes(extension.id+'/src/reader/reader.html')),'Orna Reader MIME target');
  const read=await attach(target.targetId);
  const state=()=>read(`({page:document.querySelector('#page-number')?.value,rendered:!!document.querySelector('[data-page="7"][data-rendered="true"]'),text:document.querySelector('[data-page="7"] .textLayer')?.textContent,toolbar:getComputedStyle(document.querySelector('#toolbar')).backgroundColor,palette:document.documentElement.dataset.palette,status:document.querySelector('#status')?.hidden})`);
  const initial=await wait(async()=>{const s=await state();return s.rendered&&s.text?.includes('Orna Reader page 7')&&s.status&&s;},'real page 7 render');
  assert.equal(initial.page,'7');
  assert.equal(initial.toolbar,'rgb(121, 82, 200)');
  const savedPage=number=>ctl("import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(r=>r.list()).then(x=>x.books.some(b=>b.url==="+JSON.stringify(url)+"&&b.progress?.page==="+number+"))");
  await wait(()=>savedPage(7),'explicit initial anchor saved without further page turn');
  await read("document.querySelector('#palette-toggle').click();document.querySelector('button[data-palette=green]').click()");
  const themed=await wait(async()=>{const s=await state();return s.palette==='green'&&s.rendered&&s;},'whole page palette');
  assert.equal(themed.toolbar,initial.toolbar);
  assert.equal(await read("getComputedStyle(document.querySelector('#workspace')).backgroundColor"),'rgb(212, 226, 204)');
  await read("document.querySelector('#next').click()");
  await wait(()=>read("document.querySelector('#page-number').value==='8' && !!document.querySelector('[data-page=\"8\"][data-rendered=\"true\"]')"),'next page');
  await wait(()=>ctl("import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(r=>r.list()).then(x=>x.books.some(b=>b.url==="+JSON.stringify(url)+"&&b.progress?.page===8))"),'tracked v2 progress');
  await read("document.querySelector('#search-toggle').click();document.querySelector('#search-input').value='Orna Reader page 3';document.querySelector('#search-panel').requestSubmit()");
  await wait(()=>read("document.querySelector('#page-number').value==='3' && !!document.querySelector('[data-page=\"3\"][data-rendered=\"true\"]')"),'search navigation');
  assert.ok(await read("document.querySelectorAll('.pdf-page canvas').length<=5"));
  await wait(()=>savedPage(3),'backward page persisted');
  // Opening the original URL without a fragment must restore the durable page.
  const oldTarget=target.targetId;
  await send('Target.createTarget',{url});
  const restored=await wait(async()=>(await send('Target.getTargets',{filter:[{}]})).targetInfos.find(t=>t.targetId!==oldTarget&&t.url.includes(extension.id+'/src/reader/reader.html')),'reopened Orna Reader');
  const resumed=await attach(restored.targetId);
  await wait(()=>resumed("document.querySelector('#page-number').value==='3' && !!document.querySelector('[data-page=\"3\"][data-rendered=\"true\"]')"),'durable resume without anchor');
  // A view bound to a removed record must not write to a newly enrolled
  // record for the same URL.
  const remove=await ctl("import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.send({namespace:'weblibrary',type:'remove-book',bookId:"+JSON.stringify(enroll.book.id)+"}))");
  assert.equal(remove.ok,true);
  const reenroll=await ctl("import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.send({namespace:'weblibrary',type:'enroll-link',url:"+JSON.stringify(url)+",title:'Re-enrolled PDF',shelfId:'reading'}))");
  assert.equal(reenroll.ok,true);
  assert.notEqual(reenroll.book.id,enroll.book.id);
  await resumed("document.querySelector('#next').click()");
  await wait(()=>resumed("document.querySelector('#page-number').value==='4'"),'old view navigates after reenrollment');
  await sleep(700);
  assert.equal(await savedPage(4),false,'old view cannot write to the replacement record');
  // Change account preference using the real settings refresh path. Chrome
  // ignores saved off while Edge returns to native. Cloud Sync is off throughout.
  preference=false;
  await wait(async()=>{await ctl("import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.send({namespace:'orna-cloud',type:'sync'}))");return (await handler())===!edge;},'browser-specific saved off');
  if(edge){
    preference=true;
    await wait(async()=>{await ctl("import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.send({namespace:'orna-cloud',type:'sync'}))");return await handler();},'Edge re-enabled');
  }
  eligible=false;
  await wait(async()=>{await ctl("import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.send({namespace:'orna-cloud',type:'sync'}))");return !(await handler());},'entitlement loss disables Reader');
  eligible=true;
  await wait(async()=>{await ctl("import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.send({namespace:'orna-cloud',type:'sync'}))");return await handler();},'entitlement recovery re-enables Reader');
  // Real credential loss must disable interception and invalidate open Reader.
  await ctl("chrome.storage.local.remove('swordlabAccountCredential')");
  await wait(async()=>!(await handler()),'logout disables MIME handler');
  console.log('PASS',version.trim(),'actual Orna worker/settings, MIME reader, palette, navigation, tracked progress, search and logout');
}finally{
  if(send)await send('Browser.close').catch(()=>{});
  if(proc&&proc.exitCode===null){proc.kill('SIGTERM');await Promise.race([once(proc,'exit'),sleep(2000)]);}
  server.closeAllConnections();await new Promise(r=>server.close(r));
  await rm(root,{recursive:true,force:true,maxRetries:3});
}
