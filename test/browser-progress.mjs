// Two independent Chromium profiles and SQLite fixtures with the real Edge
// schema. This tests the extension/backup path, not Edge's proprietary writer.
import {chromium} from 'playwright';
import {DatabaseSync} from 'node:sqlite';
import {mkdtemp,cp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {edgePdfRecordId} from '../src/native-progress.mjs';
import {waitForAsync} from './browser-wait.mjs';
const root=fileURLToPath(new URL('../',import.meta.url));
const temp=await mkdtemp(join(tmpdir(),'wl-progress-browser-'));
const extension=join(temp,'extension');
const pathA=join(temp,'Device A','book.pdf'),pathB=join(temp,'Device B','renamed.pdf');
const urlA=pathToFileURL(pathA).href,urlB=pathToFileURL(pathB).href;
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
async function launch(name){
 ctx=await chromium.launchPersistentContext(join(temp,name),{channel:'chromium',headless:true,locale:'en-US',ignoreDefaultArgs:['--disable-extensions'],args:['--disable-extensions-except='+extension,'--load-extension='+extension]});
 const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker',{timeout:15000});
 const id=new URL(worker.url()).host;
 const page=await ctx.newPage();
 await page.goto('chrome-extension://'+id+'/src/library.html');
 await page.waitForFunction(()=>document.querySelector('#category-filter .category-trigger'));
 return page;
}
async function send(page,type,params={}){
 const result=await page.evaluate(({type,params})=>chrome.runtime.sendMessage({namespace:'weblibrary',type,...params}),{type,params});
 assert.equal(result.ok,true,result.error);return result;
}
async function configure(page,path){
 await page.locator('#native-progress-settings').click();
 await page.locator('#native-progress-path').fill(path);
 await page.locator('#refresh-native-progress').click();
 await page.waitForFunction(()=>!document.querySelector('#refresh-native-progress').disabled&&document.querySelector('#native-progress-result').textContent.includes('Read progress for'));
 await page.locator('[data-close-progress]').click();
}
async function openAt(page,url){
 const expected=ctx.waitForEvent('page');
 await page.locator('.record-row .primary.small-button').click();
 const opened=await expected;
 await opened.waitForURL(url);
 assert.equal(opened.url(),url);
 await opened.close();
}
try{
 await mkdir(extension);for(const p of ['src','vendor','_locales','manifest.json'])await cp(join(root,p),join(extension,p),{recursive:true});
 for(const p of [pathA,pathB]){await mkdir(join(p,'..'),{recursive:true});await writeFile(p,pdf());}
 const dbA=await dbPath('Native A'),dbB=await dbPath('Native B');
 updateDb(dbA,urlA,8,1234);updateDb(dbB,urlA,2,555);
 let page=await launch('browser-a');
 assert.equal(await page.evaluate(()=>chrome.extension.isAllowedFileSchemeAccess()),true);
 await send(page,'enroll-link',{url:urlA});
 await configure(page,dbA);
 await page.locator('.pdf-reading-progress').filter({hasText:'Page 8'}).waitFor();
 updateDb(dbA,urlA,9,1235);
 // The export path itself must refresh before serializing.
 const download=page.waitForEvent('download');
 await page.locator('#export-backup').click();
 const downloaded=await download;
 const backupPath=join(temp,'portable.json');await downloaded.saveAs(backupPath);
 const snapshot=JSON.parse(await readFile(backupPath,'utf8'));
 assert.equal(snapshot.schemaVersion,4);assert.equal(snapshot.records[0].progress.page,9);
 assert.ok(!JSON.stringify(snapshot).includes('nativeProgressDb'));
 await ctx.close();ctx=undefined;
 page=await launch('browser-b');
 await configure(page,dbB);
 // Import the actual exported JSON, into an independent profile.
 page.on('dialog',d=>d.accept());
 await page.locator('#backup-file').setInputFiles(backupPath);
 await page.locator('.pdf-reading-progress').filter({hasText:'Page 9'}).waitFor();
 const saved=await send(page,'refresh-native-progress');
 assert.equal(saved.updated,0);
 await page.locator('.record-row .reading-status-menu summary').click();
 await page.locator('[data-relink-pdf]').click();
 await page.locator('#relink-pdf-path').fill(pathB);
 await page.locator('#relink-pdf-form button[type="submit"]').click();
 await page.locator('#relink-pdf-dialog').waitFor({state:'hidden'});
 assert.equal(await page.locator('.pdf-reading-progress').textContent(),'Page 9');
 updateDb(dbB,urlB,3,777);
 await send(page,'refresh-native-progress');
 assert.equal(await page.locator('.pdf-reading-progress').textContent(),'Page 9');
 await openAt(page,urlB+'#page=9');
 // Edge may not persist the restored page itself. The unchanged pre-open row
 // must not win, while a later genuine native row can be captured.
 await send(page,'refresh-native-progress');
 assert.equal(await page.locator('.pdf-reading-progress').textContent(),'Page 9');
 updateDb(dbB,urlB,6,779);await send(page,'refresh-native-progress');
 await page.locator('.pdf-reading-progress').filter({hasText:'Page 6'}).waitFor();
 const newBackup=await send(page,'export-backup');
 assert.equal(newBackup.backup.records[0].progress.page,6);
 assert.equal(newBackup.backup.records[0].url,urlB);
 // An old backup for the same relinked path must not overwrite later capture.
 const old=structuredClone(snapshot);old.records[0].url=urlB;
 await send(page,'import-backup',{backup:old});
 assert.equal((await send(page,'export-backup')).backup.records[0].progress.page,6);
 console.log('PASS two independent browser profiles: actual file fetch, display, export/import, stale guard, local relink, native resume URL, backward reading and re-export');
}finally{await ctx?.close();await rm(temp,{recursive:true,force:true});}
