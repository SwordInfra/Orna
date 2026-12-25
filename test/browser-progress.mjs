// Two disposable profiles exercise the direct Reader fallback on browsers
// without an active MIME handler. Legacy Edge rows must never replace progress.
import {chromium} from 'playwright';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,cp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {edgePdfRecordId} from './legacy-native/native-progress.mjs';
import {waitForAsync,waitForContextPage} from './browser-wait.mjs';
import {createServer} from 'node:http';
const root=fileURLToPath(new URL('../',import.meta.url));
const temp=await mkdtemp(join(tmpdir(),'wl-progress-browser-'));
const extension=join(temp,'extension');
const pathA=join(temp,'Device A','book.pdf');
const urlA=pathToFileURL(pathA).href;
function pdf(){
 const objects=['<< /Type /Catalog /Pages 2 0 R >>','','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'],kids=[];
 for(let n=1;n<=12;n++){
  const page=objects.length+1; kids.push(page+' 0 R');
  const stream='BT /F1 28 Tf 80 700 Td (Test page '+n+') Tj ET';
  objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents '+(page+1)+' 0 R >>','<< /Length '+stream.length+' >>\nstream\n'+stream+'\nendstream');
 }
 objects[1]='<< /Type /Pages /Count 12 /Kids ['+kids.join(' ')+'] >>';
 let content='%PDF-1.4\n';const offsets=[];
 for(const [i,o] of objects.entries()){offsets.push(content.length);content+=(i+1)+' 0 obj\n'+o+'\nendobj\n';}
 const pos=content.length;content+='xref\n0 '+(objects.length+1)+'\n0000000000 65535 f \n'+offsets.map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size '+(objects.length+1)+' /Root 1 0 R >>\nstartxref\n'+pos+'\n%%EOF\n';return content;
}
async function dbPath(profile){
 const dir=join(temp,profile,'Default','Pdf');await mkdir(dir,{recursive:true});
 const file=join(dir,'pdfSQLite');
 const db=new DatabaseSync(file);
 db.exec('CREATE TABLE pdf_view_recovery_data (url LONGVARCHAR PRIMARY KEY, view_info_data BLOB, date_modified REAL NOT NULL)');
 db.close();return file;
}
function updateDb(file,url,page,stamp){
 const db=new DatabaseSync(file);
 db.prepare('INSERT OR REPLACE INTO pdf_view_recovery_data VALUES(?,?,?)').run(edgePdfRecordId(url),Buffer.from(JSON.stringify({page_index:page-1,layout:0,scroll_x:0,scroll_y:2000,zoom:1,rotation:0})),stamp);
 db.close();
}
let ctx;
const server=createServer((req,res)=>{res.setHeader('Content-Type','text/html');res.end('<title>Reuse webpage</title><div id="state">Original</div>');});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const webUrl='http://127.0.0.1:'+server.address().port+'/article#chapter';
async function assertActive(page,tabId,url){
 const actual=await waitForAsync(page,async({tabId,url})=>{
   const t=await chrome.tabs.get(tabId);
   const win=await chrome.windows.get(t.windowId);
   const tabs=await chrome.tabs.query({});
   return t.active&&win.focused&&t.url===url&&tabs.filter(x=>(x.pendingUrl||x.url)===url).length===1&&t;
 },{tabId,url});
 assert.equal(actual.id,tabId);
}

async function launch(name){
 ctx=await chromium.launchPersistentContext(join(temp,name),{channel:'chromium',headless:true,locale:'en-US',ignoreDefaultArgs:['--disable-extensions'],args:['--disable-extensions-except='+extension,'--load-extension='+extension]});
 const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker',{timeout:15000});
 const id=new URL(worker.url()).host;
 await worker.evaluate(async()=>{while(!(await chrome.storage.local.get('welcomeIntroduced')).welcomeIntroduced)await new Promise(r=>setTimeout(r,50));await chrome.storage.local.set({welcomeAuthorizationPending:false});});
 const page=await ctx.newPage();
 await page.goto('chrome-extension://'+id+'/src/library.html');
 await page.waitForFunction(()=>document.querySelector('#category-filter .category-trigger'));
 return page;
}
async function send(page,type,params={}){
 const result=await page.evaluate(({type,params})=>import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.send({namespace:'weblibrary',type,...params})),{type,params});
 assert.equal(result.ok,true,result.error);return result;
}
async function seedLegacyHint(page,path){
 // Simulate an upgrade from a profile with a known Edge database.
 await page.evaluate(url=>chrome.storage.local.set({nativeProgressDb:url}),pathToFileURL(path).href);
 assert.equal(await page.locator('#native-progress-settings').count(),0);
}
async function visiblePage(reader,number){
 await reader.waitForFunction(n=>document.querySelector('#page-number')?.value===String(n)&&
   document.querySelector('.pdf-page[data-page="'+n+'"][data-rendered=true] .textLayer')?.textContent.includes('Test page '+n),number);
}
async function openReader(page,book,number){
 await page.locator('.record-row .cover-read').click();
 const tab=await waitForAsync(page,async id=>{
   const base=chrome.runtime.getURL('src/reader/reader.html');
   const {parseDirectReader}=await import(chrome.runtime.getURL('src/reader/route.mjs'));
   const {storage}=await import(chrome.runtime.getURL('src/_test-library-access.mjs'));
   const lease=await storage();
   if(lease.owner!=='guest')throw Error('Expected guest library');
   return (await chrome.tabs.query({})).find(t=>{
     const route=parseDirectReader(t.url,base);
     return route?.bookId===id&&route.accessId===lease.accessId;
   });
 },book.id);
 const reader=await waitForContextPage(ctx,tab.url);
 await visiblePage(reader,number);
 return {reader,tab};
}
async function turnPage(reader,number){
 await reader.locator('#page-number').evaluate((input,n)=>{
   input.value=String(n);input.dispatchEvent(new Event('change'));
 },number);
 await visiblePage(reader,number);
}
try{
 await mkdir(extension);for(const p of ['src','vendor','_locales','manifest.json'])await cp(join(root,p),join(extension,p),{recursive:true});
 await cp(join(root,'test/browser-library-access.mjs'),join(extension,'src/_test-library-access.mjs'));
 const manifestPath=join(extension,'manifest.json'),manifest=JSON.parse(await readFile(manifestPath,'utf8'));
 delete manifest.mime_types_handler;
 await writeFile(manifestPath,JSON.stringify(manifest));
 for(const p of [pathA]){await mkdir(join(p,'..'),{recursive:true});await writeFile(p,pdf());}
 const dbA=await dbPath('browser-a'),dbB=await dbPath('browser-b');
 updateDb(dbA,urlA,8,1234);updateDb(dbB,urlA,2,555);
 let page=await launch('browser-a');
 assert.equal(await page.evaluate(()=>chrome.extension.isAllowedFileSchemeAccess()),true);
 await seedLegacyHint(page,dbA);
 const added=await send(page,'enroll-link',{url:urlA});
 assert.equal(added.book.url,urlA);
 const first=await openReader(page,added.book,1);
 await turnPage(first.reader,9);
 await page.locator('.pdf-reading-progress').filter({hasText:/^Page 9 \/ 12$/}).waitFor();
 // A competing legacy update must not affect the guest's saved page.
 updateDb(dbA,urlA,4,1235);
 await first.reader.reload();
 await visiblePage(first.reader,9);
 const snapshot=await page.evaluate(async()=>{
   const {records}=await import(chrome.runtime.getURL('src/_test-library-access.mjs'));
   const {books,shelves}=await (await records()).list(['shelves']);
   return {books,shelves};
 });
 assert.equal(snapshot.books[0].progress.page,9);
 await ctx.close();ctx=undefined;
 page=await launch('browser-b');
 await seedLegacyHint(page,dbB);
 await page.evaluate(async ({books,shelves})=>{
   const {records}=await import(chrome.runtime.getURL('src/_test-library-access.mjs'));
   const restored=books.map(book=>{
     const next={...book,nativeProgressRestore:'pending',nativeProgressRestoreSource:'cloud'};
     delete next.nativeProgressSample;delete next.nativeReaderKey;return next;
   });
   await (await records()).replace(restored,{shelves});
 },snapshot);
 // The restored source is accessible, so wait for the actual 12-page PDF
 // metadata as well as the restored reading page before checking stale rows.
 await page.locator('.pdf-reading-progress').filter({hasText:/^Page 9 \/ 12$/}).waitFor();
 await page.locator('.record-row .record-more-menu summary').click();
 assert.equal(await page.locator('[data-relink-pdf]').count(),0);
 await page.locator('.record-row .record-more-menu summary').click();
 updateDb(dbB,urlA,3,777);
 await page.reload();
 await page.locator('.pdf-reading-progress').filter({hasText:/^Page 9 \/ 12$/}).waitFor();
 const {reader,tab}=await openReader(page,snapshot.books[0],9);
 updateDb(dbB,urlA,11,779);
 await turnPage(reader,6);
 await page.locator('.pdf-reading-progress').filter({hasText:/^Page 6 \/ 12$/}).waitFor();
 const current=await page.evaluate(async()=>{
   const {records}=await import(chrome.runtime.getURL('src/_test-library-access.mjs'));
   return (await (await records()).list()).books[0];
 });
 assert.equal(current.progress.page,6);assert.equal(current.url,urlA);
 // Move the live Reader to a different window. Reopening it must focus its
 // current document without issuing a new navigation or losing the page.
 const pdfWindow=await page.evaluate(tabId=>chrome.windows.create({tabId,focused:true,type:'normal'}),tab.id);
 assert.notEqual(pdfWindow.id,tab.windowId);
 const live=await waitForContextPage(ctx,tab.url);
 const openedAt=await live.evaluate(()=>performance.timeOrigin);
 await page.bringToFront();
 const before=await page.evaluate(()=>chrome.tabs.query({}).then(t=>t.length));
 await page.locator('.record-row .primary.small-button').click();
 await assertActive(page,tab.id,tab.url);
 assert.equal(await page.evaluate(()=>chrome.tabs.query({}).then(t=>t.length)),before);
 await visiblePage(live,6);
 assert.equal(await live.evaluate(()=>performance.timeOrigin),openedAt);
 // A webpage has live in-memory state. Switching via both UIs must not reload.
 const webBook=(await send(page,'enroll-link',{url:webUrl})).book;
 const webWindow=await page.evaluate(url=>chrome.windows.create({url,focused:true,type:'normal'}),webUrl);
 const webTab=webWindow.tabs[0].id;
 await waitForAsync(page,async({id,url})=>{const t=await chrome.tabs.get(id);return t.url===url&&t.status==='complete';},{id:webTab,url:webUrl});
 const webPage=await waitForContextPage(ctx,webUrl);
 await webPage.evaluate(()=>document.querySelector('#state').textContent='Preserved');
 await page.bringToFront();
 const webCount=await page.evaluate(()=>chrome.tabs.query({}).then(t=>t.length));
 const webRow=page.locator('.record-row').filter({hasText:webBook.title});
 assert.equal(await webRow.locator('.record-read').textContent(),'Read');
 await webRow.locator('.record-read').click();
 await assertActive(page,webTab,webUrl);
 await page.bringToFront();
 await webRow.locator('.cover-read').click();
 await assertActive(page,webTab,webUrl);
 assert.equal(await page.evaluate(()=>chrome.tabs.query({}).then(t=>t.length)),webCount);
 assert.equal(await webPage.locator('#state').textContent(),'Preserved');
 const popup=await ctx.newPage();
 await popup.goto(new URL('popup.html',page.url()).href);
 await popup.locator('.top-tab[data-view="records"]').click();
 const popupCount=await page.evaluate(()=>chrome.tabs.query({}).then(t=>t.length));
 const compact=popup.locator('.compact-record').filter({hasText:webBook.title});
 assert.equal(await compact.locator('.compact-open').textContent(),'Read');
 await compact.locator('.compact-open').click();
 await assertActive(page,webTab,webUrl);
 await popup.bringToFront();
 await compact.locator('.cover-read').click();
 await assertActive(page,webTab,webUrl);
 assert.equal(await page.evaluate(()=>chrome.tabs.query({}).then(t=>t.length)),popupCount);
 assert.equal(await webPage.locator('#state').textContent(),'Preserved');
 await popup.close();
 console.log('PASS existing PDF and webpage tabs reused across windows, original page and DOM preserved, both record interfaces');
 console.log('PASS guest Reader across two profiles, local PDF render and reload, cloud restore with stale legacy rows, backward reading');
}finally{await ctx?.close();await new Promise(resolve=>server.close(resolve));await rm(temp,{recursive:true,force:true});}
