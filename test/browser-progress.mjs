// Exercise the packaged MIME handler in two disposable guest profiles.
// The browser owns the top-level URL. Inspect the live embedded Reader via
// the test-only probe without fetching the PDF a second time.
import {chromium} from 'playwright';
import {mkdtemp,cp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {installReaderProbe} from './reader-probe.mjs';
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
let ctx;
const server=createServer((req,res)=>{
 if(req.url==='/online.pdf'){
   res.setHeader('Content-Type','application/pdf');
   return res.end(pdf());
 }
 res.setHeader('Content-Type','text/html');
 res.end('<title>Reuse webpage</title><div id="state">Original</div>');
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
const webUrl=origin+'/article#chapter';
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
 const status=await page.evaluate(async()=>{
   const {storage}=await import(chrome.runtime.getURL('src/_test-library-access.mjs'));
   const handler=chrome.mimeHandler??globalThis.browser?.mimeHandler;
   const options=await handler.getMimeHandlerOptions('application/pdf');
   return {owner:(await storage()).owner,mime:options.enabled!==false,file:await chrome.extension.isAllowedFileSchemeAccess()};
 });
 assert.deepEqual(status,{owner:'guest',mime:true,file:true});
 return page;
}
async function send(page,type,params={}){
 const result=await page.evaluate(({type,params})=>import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.send({namespace:'weblibrary',type,...params})),{type,params});
 assert.equal(result.ok,true,result.error);return result;
}
async function visiblePage(page,tab,number,previousOrigin){
 return waitForAsync(page,async({id,url,number,previousOrigin})=>{
   const current=await chrome.tabs.get(id);
   if(current.url!==url||current.pendingUrl)return false;
   const view=await chrome.runtime.sendMessage({namespace:'orna-test-reader',tabId:id,fixturePage:true}).catch(()=>null);
   return view?.ready&&view.rendered&&view.tracked&&view.page===number&&view.fixturePage===number&&
     Number.isFinite(view.timeOrigin)&&view.timeOrigin!==previousOrigin&&view;
 },{id:tab.id,url:tab.url,number,previousOrigin});
}
async function openReader(page,book,number){
 // The cover can contain a separate site-permission button. Opening the
 // original PDF via the row action must work without granting cover access.
 const button=book.type==='local'?'.cover-read':'.primary.small-button';
 await page.locator('.record-row[data-record-id="'+book.id+'"] '+button).click();
 const tab=await waitForAsync(page,async url=>
   (await chrome.tabs.query({active:true})).find(t=>t.url===url&&t.status==='complete'),book.url);
 const view=await visiblePage(page,tab,number);
 return {tab,view};
}
async function turnPage(page,tab,number){
 const state=await page.evaluate(({tabId,goTo})=>chrome.runtime.sendMessage({
   namespace:'orna-test-reader',tabId,goTo
 }),{tabId:tab.id,goTo:number});
 assert.ok(state?.ready&&state.tracked);
 return visiblePage(page,tab,number);
}
try{
 await mkdir(extension);for(const p of ['src','vendor','_locales','manifest.json'])await cp(join(root,p),join(extension,p),{recursive:true});
 await cp(join(root,'test/browser-library-access.mjs'),join(extension,'src/_test-library-access.mjs'));
 await installReaderProbe(extension);
 await mkdir(join(pathA,'..'),{recursive:true});
 await writeFile(pathA,pdf());
 let page=await launch('browser-a');
 const added=await send(page,'enroll-link',{url:urlA});
 assert.equal(added.book.url,urlA);
 const first=await openReader(page,added.book,1);
 await turnPage(page,first.tab,9);
 await page.locator('.pdf-reading-progress').filter({hasText:/^Page 9 \/ 12$/}).waitFor();
 await page.evaluate(tabId=>chrome.tabs.reload(tabId),first.tab.id);
 await visiblePage(page,first.tab,9,first.view.timeOrigin);
 const snapshot=await page.evaluate(async()=>{
   const {records}=await import(chrome.runtime.getURL('src/_test-library-access.mjs'));
   const {books,shelves}=await (await records()).list(['shelves']);
   return {books,shelves};
 });
 assert.equal(snapshot.books[0].progress.page,9);
 await ctx.close();ctx=undefined;
 page=await launch('browser-b');
 await page.evaluate(async ({books,shelves})=>{
   const {records}=await import(chrome.runtime.getURL('src/_test-library-access.mjs'));
   await (await records()).replace(books,{shelves});
 },snapshot);
 // Wait for the second profile to show both metadata and the imported page.
 await page.locator('.pdf-reading-progress').filter({hasText:/^Page 9 \/ 12$/}).waitFor();
 await page.locator('.record-row .record-more-menu summary').click();
 assert.equal(await page.locator('[data-relink-pdf]').count(),0);
 await page.locator('.record-row .record-more-menu summary').click();
 await page.reload();
 await page.locator('.pdf-reading-progress').filter({hasText:/^Page 9 \/ 12$/}).waitFor();
 const {tab}=await openReader(page,snapshot.books[0],9);
 const turned=await turnPage(page,tab,6);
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
 const live=await visiblePage(page,tab,6);
 assert.equal(live.timeOrigin,turned.timeOrigin);
 await page.bringToFront();
 const before=await page.evaluate(()=>chrome.tabs.query({}).then(t=>t.length));
 await page.locator('.record-row .primary.small-button').click();
 await assertActive(page,tab.id,tab.url);
 assert.equal(await page.evaluate(()=>chrome.tabs.query({}).then(t=>t.length)),before);
 assert.equal((await visiblePage(page,tab,6)).timeOrigin,live.timeOrigin);
 // HTTP PDFs also keep their original address across a turn and reload.
 await page.bringToFront();
 const online=(await send(page,'enroll-link',{url:origin+'/online.pdf'})).book;
 const remote=await openReader(page,online,1);
 await turnPage(page,remote.tab,4);
 await waitForAsync(page,async id=>{
   const {records}=await import(chrome.runtime.getURL('src/_test-library-access.mjs'));
   return (await (await records()).get(id))?.progress?.page===4;
 },online.id);
 await page.evaluate(tabId=>chrome.tabs.reload(tabId),remote.tab.id);
 await visiblePage(page,remote.tab,4,remote.view.timeOrigin);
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
 await compact.locator('.record-more-menu summary').click();
 assert.equal(await compact.locator('.compact-open').textContent(),'Continue reading');
 await compact.locator('.compact-open').click();
 await assertActive(page,webTab,webUrl);
 await popup.bringToFront();
 await compact.locator('.cover-read').click();
 await assertActive(page,webTab,webUrl);
 assert.equal(await page.evaluate(()=>chrome.tabs.query({}).then(t=>t.length)),popupCount);
 assert.equal(await webPage.locator('#state').textContent(),'Preserved');
 await popup.close();
 console.log('PASS existing PDF and webpage tabs reused across windows, original page and DOM preserved, both record interfaces');
 console.log('PASS guest MIME Reader across two profiles, original file and HTTP URLs, render and reload, snapshot restore, backward reading');
}finally{await ctx?.close();await new Promise(resolve=>server.close(resolve));await rm(temp,{recursive:true,force:true});}
