import {setFixtureCredential} from './browser-fixture-login.mjs';
import assert from 'node:assert/strict';
// Integration acceptance against a sibling SwordLab checkout with its real
// Worker, D1 migrations and R2 multipart binding. Only network transport is
// routed to isolated Miniflare; browser file access and extension code are real.
import {chromium} from 'playwright';
import {waitForAsync} from './browser-wait.mjs';
assert.equal(process.env.PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS,'1','Enable service worker network interception');
import {mkdtemp,writeFile,readFile,rm,cp,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
assert.ok(process.env.SWORDLAB_WEBSITE_DIR,'Set SWORDLAB_WEBSITE_DIR to the backend checkout with npm ci completed');
const site=resolve(process.env.SWORDLAB_WEBSITE_DIR);
const root=fileURLToPath(new URL('../',import.meta.url));
const requireSite=createRequire(join(site,'package.json'));
const {Miniflare,convertV4MiniflareOptions}=await import(pathToFileURL(requireSite.resolve('miniflare')).href);
const {default:worker}=await import(pathToFileURL(join(site,'src/index.mjs')).href);
const {digest}=await import(pathToFileURL(join(site,'src/shared/auth/extension.mjs')).href);
const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'test'},r2Buckets:['ORNA_STORAGE'],compatibilityDate:'2026-10-26'}));
const temp=await mkdtemp(join(tmpdir(),'orna-local-flow-'));
let ctx;
try{
const db=await mf.getD1Database('AUTH_DB'),bucket=await mf.getR2Bucket('ORNA_STORAGE');
for(const name of ['0001_auth','0002_extension','0003_orna_progress','0004_orna_settings','0005_orna_library','0006_orna_pdf_storage','0007_orna_online_pdf_preference','0008_orna_pdf_objects','0009_orna_pdf_generation','0010_orna_pdf_storage_usage','0011_orna_pdf_metadata']){
 const sql=(await readFile(join(site,'migrations/auth/'+name+'.sql'),'utf8')).replace(/^--.*$/gm,'');
 for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
}
const user='fixture-user',token='a'.repeat(43),now=Date.now(),expires=new Date(now+3600000).toISOString();
const env={AUTH_DB:db,ORNA_CRX_EXTENSION_ID:'a'.repeat(32),ORNA_STORAGE:bucket,BETTER_AUTH_SECRET:crypto.randomUUID()+crypto.randomUUID(),ORNA_R2_ACCOUNT_ID:'232788d3407697ae7499726ff487c2a2',ORNA_R2_ACCESS_KEY_ID:'b'.repeat(32),ORNA_R2_SECRET_ACCESS_KEY:'c'.repeat(64)};
await db.prepare('INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)').bind(user,user,user+'@example.test',expires,expires).run();
await db.prepare('INSERT INTO session (id,expiresAt,token,createdAt,updatedAt,userId) VALUES (?,?,?,?,?,?)').bind(user,expires,user,expires,expires,user).run();
await db.prepare('INSERT INTO extension_session VALUES (?,?,?,?)').bind(await digest(token),'a'.repeat(32),user,now+3600000).run();
await db.prepare("INSERT INTO orna_settings(user_id,sync_mode,updated_at,sync_local_pdfs,store_online_pdfs) VALUES (?,'orna_cloud',?,0,1)").bind(user,now).run();
const req=(path,method='GET',body)=>worker.fetch(new Request('https://swordlab.dev/api/orna/v1/'+path,{method,headers:{authorization:'Bearer '+token,...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined}),env,{});
assert.equal((await req('library/consent','POST',{version:1})).status,200);
const ext=join(temp,'extension');await mkdir(ext);
for(const p of ['src','vendor','_locales','manifest.json'])await cp(join(root,p),join(ext,p),{recursive:true});
await cp(join(root,'test/browser-library-access.mjs'),join(ext,'src/_test-library-access.mjs'));
const manifest=JSON.parse(await readFile(join(ext,'manifest.json'),'utf8'));
manifest.host_permissions.push('https://swordlab.dev/*');await writeFile(join(ext,'manifest.json'),JSON.stringify(manifest));
const pdf=join(temp,'本地测试文档 120页 (中文路径), 空格与标点.pdf');
// Real one-page PDF with enough valid stream whitespace to require two
// multipart requests. The xref offsets are calculated from the actual bytes.
const stream='q '+ ' '.repeat(9*1024*1024)+' Q';
const pdfObjects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Count 1 /Kids [3 0 R] >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> /Contents 4 0 R >>','<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream'];
let doc='%PDF-1.7\n';const offsets=[];
for(const [i,object] of pdfObjects.entries()){offsets.push(doc.length);doc+=(i+1)+' 0 obj\n'+object+'\nendobj\n';}
const xref=doc.length;doc+='xref\n0 5\n0000000000 65535 f \n'+offsets.map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF';
const bytes=Buffer.from(doc);await writeFile(pdf,bytes);
const fileUrl=pathToFileURL(pdf).href;
const launch=profile=>chromium.launchPersistentContext(join(temp,profile),{...(process.env.WEBLIBRARY_CHROME?{executablePath:process.env.WEBLIBRARY_CHROME}:{channel:'chromium'}),headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--no-sandbox','--disable-extensions-except='+ext,'--load-extension='+ext,'--host-resolver-rules=MAP swordlab.dev ~NOTFOUND, MAP *.r2.cloudflarestorage.com ~NOTFOUND']});
ctx=await launch('profile');
const calls=[];let partStarted,releasePart;
const firstPart=new Promise(r=>partStarted=r),partGate=new Promise(r=>releasePart=r);
async function routeBackend(context){
await context.route('https://swordlab.dev/**',async route=>{
 try{
 const r=route.request(),headers=await r.allHeaders(),url=r.url(),method=r.method(),body=r.postDataBuffer();
 if(!url.includes('/api/orna/v1/'))return route.fulfill({status:404,body:'fixture'});
 const res=await worker.fetch(new Request(url,{method,headers,body:method==='GET'||method==='HEAD'?undefined:body}),env,{});
 const data=Buffer.from(await res.arrayBuffer());const op=new URL(url).pathname.replace(/\/pdf\/[\w-]{43}/,'/pdf/:key').split('/').slice(4).join('/');
 let error;try{error=JSON.parse(data).error;}catch{}
 calls.push({method,op,status:res.status,...(error?{error}:{})});
 console.log('API',method,op,res.status,error||'');
 await route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:data});
 }catch(e){console.error('API fixture',e.message);await route.fulfill({status:500,body:'fixture failure'});}
});
await context.route('https://*.r2.cloudflarestorage.com/**',async route=>{
 try{
 const r=route.request(),url=new URL(r.url());
 const objectKey=decodeURIComponent(url.pathname.slice('/orna-storage/'.length));
 assert.equal(await r.headerValue('authorization'),null);
 if(r.method()==='GET'){const obj=await bucket.get(objectKey);return route.fulfill({status:obj?200:404,contentType:'application/pdf',body:obj?Buffer.from(await obj.arrayBuffer()):''});}
 assert.equal(r.method(),'PUT');
 if(Number(url.searchParams.get('partNumber'))===1){partStarted();await partGate;}
 const part=await bucket.resumeMultipartUpload(objectKey,url.searchParams.get('uploadId')).uploadPart(Number(url.searchParams.get('partNumber')),r.postDataBuffer());
 calls.push({op:'R2 PUT',status:200,size:r.postDataBuffer().length});
 console.log('R2 PUT',r.postDataBuffer().length);
 await route.fulfill({status:200,headers:{etag:part.etag,'access-control-expose-headers':'etag'},body:''});
 }catch(e){console.error('R2 fixture',e.message);await route.fulfill({status:500,body:'fixture failure'});}
});
}
await routeBackend(ctx);
async function openLibrary(context){
const settingsPage=await context.newPage();await settingsPage.goto('chrome://extensions/');
// Query the installed disposable extension even if its MV3 worker has already suspended.
const id=await settingsPage.evaluate(async()=>{const items=await chrome.developerPrivate.getExtensionsInfo({includeDisabled:false});return items.find(i=>i.name==='Orna')?.id;});
assert.ok(id,'test extension installed');
await settingsPage.evaluate(id=>chrome.developerPrivate.updateExtensionConfiguration({extensionId:id,fileAccess:true}),id);
await settingsPage.close();await new Promise(r=>setTimeout(r,800));
const page=await context.newPage();await page.goto('chrome-extension://'+id+'/src/welcome.html');
await page.waitForFunction(async()=>(await chrome.storage.local.get('welcomeIntroduced')).welcomeIntroduced===true);
await page.evaluate(()=>chrome.storage.local.set({welcomeAuthorizationPending:false}));
await page.goto('chrome-extension://'+id+'/src/library.html');
await page.waitForSelector('#category-filter .category-trigger');
assert.equal(await page.evaluate(()=>chrome.extension.isAllowedFileSchemeAccess()),true);
assert.equal(await page.evaluate(()=>chrome.permissions.contains({origins:['https://232788d3407697ae7499726ff487c2a2.r2.cloudflarestorage.com/*']})),true,'shipping manifest must authorize private R2 without optional all-site access');
assert.equal(await page.evaluate(()=>chrome.permissions.contains({origins:['https://*/*']})),false);
return page;
}
let page=await openLibrary(ctx);
const command=(namespace,type,params={})=>page.evaluate(({namespace,type,params})=>import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.send({namespace,type,...params})),{namespace,type,params});
page=await setFixtureCredential(page,{token,expiresAt:now+3600000,user:{id:user,name:user,email:user+'@example.test'}});
await page.evaluate(async()=>{const {openAccountLibrary,libraryStorageKey}=await import(chrome.runtime.getURL('src/account-library-storage.mjs'));const lease=await openAccountLibrary(chrome.storage.local),key=libraryStorageKey(lease.owner,'ornaPdfStorageV1');window.pdfStates=[];chrome.storage.onChanged.addListener((changes,area)=>{if(area==='local'&&changes[key])window.pdfStates.push(Object.values(changes[key].newValue?.records||{}).map(x=>({status:x.status,reason:x.reason})));});});
const added=await command('weblibrary','enroll-link',{url:fileUrl,title:'本地测试文档'});console.log('enroll',added.ok,added.book?.id,added.error);
assert.ok(added.ok&&added.book?.type==='local');

console.log('cloud status',await command('orna-cloud','status'));
console.log('manual sync',await command('orna-cloud','sync'));
// Even with full local PDF archival disabled, both metadata fields are
// populated from the real browser's cover renderer.
async function waitMetadata(n){
  for(let i=0;i<120;i++){
    const count=await db.prepare('SELECT COUNT(*) AS n FROM orna_pdf_metadata WHERE user_id=? AND page_count=1 AND cover_key IS NOT NULL').bind(user).first();
    if(count.n===n)return;
    await new Promise(r=>setTimeout(r,250));
  }
  throw Error('PDF metadata did not reach D1/R2');
}
await waitMetadata(1);
assert.equal((await bucket.list({prefix:'covers/'+user+'/'})).objects.length,1);
console.log('PASS page count and cover stored even before PDF archive enabled');
// One local PDF was registered while its file-storage opt-in was off.
// Model the settings alarm firing after a server-side toggle, without manually
// sending a full sync command or waiting for the independent two-minute alarm.
assert.equal(calls.filter(c=>c.op.endsWith('upload-start')).length,0);
console.log('INITIAL',JSON.stringify(await command('orna-pdf-storage','snapshot')));
const {setSettings}=await import(pathToFileURL(join(site,'src/products/orna/settings.mjs')).href);
await setSettings(db,user,{sync_mode:'orna_cloud',sync_local_pdfs:true,store_online_pdfs:true,online_pdf_preference:'source',expected_updated_at:now});
await page.evaluate(()=>chrome.alarms.create('orna-cloud-settings',{when:Date.now()+100}));
let enabled=false;
for(let i=0;i<40;i++){
 enabled=await page.evaluate(()=>(import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.storage()).then(storage=>storage.get('ornaPdfStorageV1'))).then(s=>s.ornaPdfStorageV1?.localEnabled));
 if(enabled)break;
 await new Promise(r=>setTimeout(r,250));
}
assert.equal(enabled,true,'local setting refreshed');
// Observe the actual transfer state in the record row while part 1 is
// held by the test transport. No manual full sync or cloud-progress alarm.
try{
 await Promise.race([firstPart,new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('No upload started after settings refresh')),15000);timer.unref();})]);
 await page.waitForFunction(id=>document.querySelector('[data-record-id="'+id+'"] .pdf-cloud-icon')?.dataset.status==='uploading',added.book.id);
 console.log('PASS upload started automatically; UI uploading');
}finally{releasePart();}
let result;
for(let i=0;i<60;i++){
 result=await command('orna-pdf-storage','snapshot');
 if(result.records?.[added.book.id]?.status==='stored'||result.records?.[added.book.id]?.status==='error')break;
 await new Promise(r=>setTimeout(r,250));
}
console.log('RESULT',JSON.stringify(result));console.log('TRANSITIONS',JSON.stringify(await page.evaluate(()=>window.pdfStates)));
console.log('CALLS',JSON.stringify(calls));
assert.equal(result.records?.[added.book.id]?.status,'stored');
const objects=await bucket.list({prefix:user+'/'});assert.equal(objects.objects.length,1);
const actual=Buffer.from(await (await bucket.get(objects.objects[0].key)).arrayBuffer());assert.deepEqual(actual,bytes);
assert.equal(calls.filter(c=>c.op.endsWith('upload-start')).length,1);
assert.equal(calls.filter(c=>c.op==='R2 PUT').length,2);
const row=await db.prepare('SELECT payload FROM orna_library WHERE user_id=?').bind(user).first();
const payload=JSON.parse(row.payload);assert.equal(payload.source,'local_pdf');assert.equal(payload.url,fileUrl);
assert.ok(payload.local_id);
assert.equal(await page.evaluate(async id=>(await (import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.storage()).then(storage=>storage.get('book:'+id))))['book:'+id].url,added.book.id),fileUrl);

await page.waitForFunction(id=>document.querySelector('[data-record-id="'+id+'"] .pdf-cloud-icon')?.dataset.status==='stored',added.book.id);
console.log('PASS single local PDF archived, byte-identical; UI stored');

// Enroll a second local file after login with Cloud Sync already on. No
// explicit sync or setting toggle is issued for this new record.
const pdf2=join(temp,'第二份 本地 PDF.pdf');
await writeFile(pdf2,bytes);
const fileUrl2=pathToFileURL(pdf2).href;
const added2=await command('weblibrary','enroll-link',{url:fileUrl2,title:'第二份 本地 PDF'});
assert.ok(added2.ok&&added2.book?.type==='local');
await page.waitForFunction(id=>document.querySelector('[data-record-id="'+id+'"] .pdf-cloud-icon')?.dataset.status==='stored',added2.book.id,{timeout:30000});
assert.equal(calls.filter(c=>c.op.endsWith('upload-start')).length,2);
const saved=await db.prepare('SELECT payload FROM orna_library WHERE user_id=? AND payload IS NOT NULL').bind(user).all();
const sourceUrls=saved.results.map(row=>JSON.parse(row.payload)).filter(p=>p.source==='local_pdf').map(p=>p.url).sort();
assert.deepEqual(sourceUrls,[fileUrl,fileUrl2].sort());
console.log('PASS new local PDF uploaded automatically after login');
await waitMetadata(2);
// Seed actual progress through the authenticated service, not local cache.
const {recordKey}=await import('../src/cloud-progress.mjs');
const sourceBook=await page.evaluate(async id=>(await (import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.storage()).then(storage=>storage.get('book:'+id))))['book:'+id],added.book.id);
const progressKey=await recordKey(user,sourceBook);
const progress=await req('progress/push','POST',{changes:[{key:progressKey,page:1,base_revision:0,device_id:crypto.randomUUID(),mutation_id:crypto.randomUUID()}]});
assert.equal(progress.status,200);assert.equal((await progress.json()).results[0].status,'applied');

// A fresh browser profile has no extension state at all. Recover only
// from the private cloud catalog, with the original local files still present.
await ctx.close();
await rm(pdf);await rm(pdf2);
const restoreCallStart=calls.length;
ctx=await launch('fresh-profile');
await routeBackend(ctx);
page=await openLibrary(ctx);
assert.equal(await page.evaluate(async()=>((await (import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.storage()).then(storage=>storage.get('bookIndex')))).bookIndex||[]).length),0);

page=await setFixtureCredential(page,{token,expiresAt:now+3600000,user:{id:user,name:user,email:user+'@example.test'}});
const restored=await command('orna-cloud','sync');
assert.equal(restored.syncState,'success');
const restoredBooks=await page.evaluate(async()=>{const {bookIndex=[]}=await (import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.storage()).then(storage=>storage.get('bookIndex')));return Object.values(await (import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.storage()).then(storage=>storage.get(bookIndex.map(b=>'book:'+b.id)))));});
assert.deepEqual(restoredBooks.filter(b=>b.type==='local').map(b=>b.url).sort(),[fileUrl,fileUrl2].sort());
assert.ok(restoredBooks.every(b=>b.cloudLocalId&&b.url===b.cloudSourceUrl));
assert.equal(calls.filter(c=>c.op.endsWith('upload-start')).length,2,'restoring metadata does not reupload');
console.log('PASS empty extension storage restores both local file URLs from cloud');
assert.ok(restoredBooks.every(b=>b.pdfMetadata?.pageCount===1&&b.cloudPdfMetadata?.coverId));
const progressBook=restoredBooks.find(b=>b.url===fileUrl);
assert.equal(progressBook.progress.page,1);
await page.locator('[data-record-id="'+progressBook.id+'"] .record-progress-percent').filter({hasText:'100%'}).waitFor();
for(const b of restoredBooks){
 const blob=await waitForAsync(page,async id=>{
   const status=(await (import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.storage()).then(storage=>storage.get('coverStatuses')))).coverStatuses?.[id];
   if(status?.state!=='ready')return false;
   const cache=await import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.cache());
   const blob=await cache.getCoverBlob(id);
   return blob&&{size:blob.size,type:blob.type};
 },b.id,{timeout:30000});
 assert.ok(blob.size>0&&blob.type==='image/jpeg');
}
assert.ok(calls.filter(c=>c.method==='GET'&&c.op.startsWith('pdf-metadata/')&&c.op.endsWith('/cover')&&c.status===200).length>=2);
assert.equal(calls.slice(restoreCallStart).filter(c=>c.op.endsWith('/open-direct')).length,0,'restoring thumbnails must not request original PDF URLs');
console.log('PASS both fresh-profile covers and page counts recovered from D1/R2 with original PDF files deleted');
}finally{await ctx?.close();await mf.dispose();await rm(temp,{recursive:true,force:true});}
