// Real Windows Edge acceptance: fresh local PDF browse, selection and enrollment.
// Use an isolated browser profile and a disposable unpacked build, never the
// user's browser or account. No policy, native-host or security-setting changes.
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {spawn} from 'node:child_process';
import {existsSync,openSync,closeSync} from 'node:fs';
import {mkdtemp,mkdir,writeFile,readFile,cp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {waitForAsync,waitForContextPage} from './browser-wait.mjs';
import {setTimeout as sleep} from 'node:timers/promises';
assert.equal(process.platform,'win32');
assert.equal(process.env.GITHUB_ACTIONS,'true');
const root=fileURLToPath(new URL('../',import.meta.url));
const temp=await mkdtemp(join(tmpdir(),'orna-local-browse-'));
const profile=join(temp,'profile'),extension=join(temp,'extension');
const evidence=join(root,'artifacts','windows-local-pdf');
await mkdir(evidence,{recursive:true});
const exe=[process.env['ProgramFiles(x86)'],process.env.ProgramFiles,process.env.LOCALAPPDATA].filter(Boolean).map(p=>join(p,'Microsoft','Edge','Application','msedge.exe')).find(existsSync);
assert.ok(exe,'Windows Edge required');
const fileName='Orna 本地 PDF (test).pdf';
const folder=join(temp,'PDF files');
await mkdir(folder);
const file=join(folder,fileName);
const fileUrl=pathToFileURL(file).href;
const dirUrl=pathToFileURL(folder+'/').href;
function pdf(){
 const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << >> /Contents 4 0 R >>','<< /Length 0 >>\nstream\n\nendstream'];
 let doc='%PDF-1.4\n',offsets=[];
 for(const [i,o] of objects.entries()){offsets.push(doc.length);doc+=(i+1)+' 0 obj\n'+o+'\nendobj\n';}
 const xref=doc.length;
 return doc+'xref\n0 5\n0000000000 65535 f \n'+offsets.map(o=>String(o).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';
}
await writeFile(file,pdf());
let child,browser,context;
try{
 await mkdir(extension);
 for(const path of ['src','vendor','_locales','manifest.json'])await cp(join(root,path),join(extension,path),{recursive:true});
 await cp(join(root,'test/browser-library-access.mjs'),join(extension,'src/_test-library-access.mjs'));
 const log=openSync(join(evidence,'edge.log'),'a');
 // Edge's native developer-mode warning blocks headed CDP input. Use the
 // installed branded Edge in unified headless mode, as the existing real-Edge
 // Linux acceptance does. The Windows file loader and native PDF code are real.
 try{child=spawn(exe,['--headless=new','--window-size=1200,850','--user-data-dir='+profile,'--remote-debugging-port=0','--no-first-run','--no-default-browser-check','--enable-logging=stderr','--load-extension='+extension,'--lang=en-US','about:blank'],{stdio:['ignore',log,log]});}finally{closeSync(log);}
 let port;
 const deadline=Date.now()+40000;
 while(Date.now()<deadline){
  assert.equal(child.exitCode,null,'Edge stopped before CDP ready');
  try{
   const p=Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);
   if(p>0&&(await fetch('http://127.0.0.1:'+p+'/json/version',{signal:AbortSignal.timeout(1000)})).ok){port=p;break;}
  }catch{}
  await sleep(300);
 }
 assert.ok(port,'Edge CDP did not become ready');
 browser=await chromium.connectOverCDP('http://127.0.0.1:'+port,{noDefaults:true});
 context=browser.contexts()[0];
 const worker=context.serviceWorkers().find(w=>w.url().endsWith('/src/background.js'))||await context.waitForEvent('serviceworker',{predicate:w=>w.url().endsWith('/src/background.js'),timeout:25000});
 const id=new URL(worker.url()).host;
 const library=await context.newPage();
 await library.goto('chrome-extension://'+id+'/src/welcome.html');
 await waitForAsync(library,async()=>(await chrome.storage.local.get('welcomeIntroduced')).welcomeIntroduced===true);
 // As in the existing browser suite, bypass only the disposable fixture's
 // onboarding gate. File access itself is checked, not mocked or granted.
 assert.equal(await library.evaluate(()=>chrome.extension.isAllowedFileSchemeAccess()),true);
 await library.evaluate(()=>chrome.storage.local.set({welcomeAuthorizationPending:false}));
 // Close the separate automatically opened welcome page from installation.
 for(const p of context.pages())if(p!==library&&p.url()==='chrome-extension://'+id+'/src/welcome.html')await p.close();
 await library.goto('chrome-extension://'+id+'/src/library.html');
 await library.bringToFront();
 await library.waitForSelector('#category-filter .category-trigger');
 assert.equal(await library.evaluate(async()=> (await chrome.runtime.getPlatformInfo()).os),'win');
 assert.deepEqual(await library.evaluate(async()=> (await import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(store=>store.list())).books),[]);
 await library.locator('[data-view="add"]').click();
 await library.locator('[data-add-method="local"]').click();
 console.log('Stage: first local browse on fresh Windows library');
 await library.locator('#browse-local-pdf').click();
 const browse=await waitForContextPage(context,'file:///C:/',{timeout:15000});

 await browse.waitForFunction(()=>location.href==='file:///C:/'&&!!document.querySelector('table')&&!!document.querySelector('a[href]'));
 await browse.screenshot({path:join(evidence,'drive-root.png')});
 // Navigation here represents the user's directory choice. The actual PDF
 // link is selected from Edge's native directory listing.
 console.log('Stage: Windows drive root displayed');
 await browse.goto(dirUrl);
 await browse.getByRole('link',{name:fileName,exact:true}).click({noWaitAfter:true});
 await library.locator('#local-pdf-selection').waitFor({state:'visible'});
 await library.bringToFront();
 console.log('Stage: native listing selected PDF');
 assert.equal(await library.locator('#local-pdf-name').textContent(),fileName);
 await library.locator('#link-add-menu .category-trigger').click();
 await library.locator('#link-add-menu [data-option-id="reading"]').click();
 await library.locator('#link-submit').click();
 const record=await waitForAsync(library,async url=>(await import(chrome.runtime.getURL('src/_test-library-access.mjs')).then(m=>m.records()).then(store=>store.list())).books.find(b=>b.url===url),fileUrl);
 assert.equal(record.kind,'pdf');
 assert.equal(record.type,'local');
 assert.equal(record.url,fileUrl);
 await library.locator('#local-pdf-empty').waitFor({state:'visible'});
 console.log('Stage: persisted local PDF source path');
 await library.locator('#browse-local-pdf').click();
 const recent=await waitForContextPage(context,dirUrl,{timeout:15000});
 await recent.getByRole('link',{name:fileName,exact:true}).waitFor();
 await writeFile(join(evidence,'result.json'),JSON.stringify({edgeVersion:browser.version(),firstDirectory:'file:///C:/',recordUrl:record.url,recentDirectory:recent.url()},null,2));
 console.log('PASS real Windows Edge: first drive root, Unicode PDF selection, persisted source URL, recent folder');
}catch(error){
 console.error('Windows local PDF acceptance failed:',error.message);
 if(context)await writeFile(join(evidence,'failure-pages.json'),JSON.stringify(context.pages().map(p=>({url:p.url(),closed:p.isClosed()})),null,2));
 throw error;
}finally{
 if(context)for(const [i,page] of context.pages().entries())await page.screenshot({path:join(evidence,'page-'+i+'.png')}).catch(()=>{});
 if(browser){const session=await browser.newBrowserCDPSession().catch(()=>null);await session?.send('Browser.close').catch(()=>{});await browser.close().catch(()=>{});}
 if(child&&child.exitCode===null){for(let i=0;i<20&&child.exitCode===null;i++)await sleep(250);if(child.exitCode===null)child.kill();}
 await rm(temp,{recursive:true,force:true}).catch(()=>{});
}
