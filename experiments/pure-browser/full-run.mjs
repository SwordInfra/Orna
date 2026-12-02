import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,readdir} from 'node:fs/promises';
import {createServer} from 'node:http';
import {spawn,execFileSync} from 'node:child_process';
import {generateKeyPairSync,createHash,randomUUID} from 'node:crypto';
import {homedir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright';
import {buildBundles} from './build-bundles.mjs';
import {fixturePdf} from '../../test/native-pdf-fixture.mjs';
const here=dirname(fileURLToPath(import.meta.url));
const executablePath=process.env.ORNA_FS_BROWSER;
const browserVersion=executablePath?execFileSync(executablePath,['--version'],{encoding:'utf8'}).trim():'Playwright Chromium';
const edge=/Microsoft Edge/i.test(browserVersion);
const root=await mkdtemp(join(homedir(),'orna-fs-full-'));
const directory=join(root,'Orna'),profile=join(root,'profile'),receipt=join(root,'chooser.log'),ready=join(root,'portal.ready');
const key=generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({type:'spki',format:'der'});
const id=createHash('sha256').update(key).digest('hex').slice(0,32).replace(/[0-9a-f]/g,n=>String.fromCharCode(97+parseInt(n,16)));
const token=randomUUID(),credential={token:'A'.repeat(43),expiresAt:Date.now()+86400000};
const report={browser:browserVersion,platform:process.platform,cases:[],result:'incomplete'};
const record=(name,data={})=>{report.cases.push({...data,case:name});console.log('PASS',name,JSON.stringify(data));};
let bundles,context,portal;
const server=createServer((req,res)=>{
 const url=new URL(req.url,'http://127.0.0.1');
 res.setHeader('Cache-Control','no-store');
 if(url.pathname==='/bundle/'+bundles.from||url.pathname==='/bundle/'+bundles.to){
  res.setHeader('Content-Type','application/json');
  return res.end(JSON.stringify(url.pathname.endsWith(bundles.from)?bundles.old.envelope:bundles.next.envelope));
 }
 if(url.pathname==='/book.pdf'){res.setHeader('Content-Type','application/pdf');return res.end(fixturePdf());}
 if(url.pathname==='/article'){res.setHeader('Content-Type','text/html');return res.end('<title>Fixture article</title>');}
 const name=url.pathname==='/'?'fixture.html':url.pathname.slice(1);
 if(!Object.hasOwn(bundles.extras,name)||name==='installation-token.txt'){res.statusCode=404;return res.end();}
 res.setHeader('Content-Type',name.endsWith('.html')?'text/html':'text/javascript');res.end(bundles.extras[name]);
});
async function launch(){
 context=await chromium.launchPersistentContext(profile,{executablePath,channel:executablePath?undefined:'chromium',headless:false,viewport:null,
  ignoreDefaultArgs:['--disable-extensions'],args:['--ozone-platform=x11','--no-sandbox','--disable-dev-shm-usage','--no-first-run','--no-default-browser-check','--disable-background-networking','--enable-unsafe-extension-debugging','--force-renderer-accessibility','--lang=en-US','--window-size=1200,850','--proxy-server=127.0.0.1:1']});
}
async function pageAt(url){const p=await context.newPage();await p.goto(url);return p;}
async function action(page,name,{prompt=false,timeout=240000}={}){
 await page.bringToFront();
 await page.locator('#'+name).click();
 let helper;
 if(prompt){
  console.log('USER CONSENT',name,'— approve the isolated browser permission prompt');
  if(process.env.ORNA_FS_AUTO_CONSENT==='1'){
   helper=spawn('/usr/bin/python3',[join(here,'consent.py'),'allow'],{stdio:'inherit'});
  }
 }
 try{await page.waitForFunction(()=>['ok','error'].includes(document.querySelector('#status').textContent),{},{timeout});}
 finally{helper?.kill();}
 const status=await page.locator('#status').textContent(),result=JSON.parse(await page.locator('#result').textContent());
 assert.equal(status,'ok',JSON.stringify(result));record(name,result);return result;
}
async function diskVerify(expected){
 let count=0;
 async function walk(path=''){
  for(const entry of await readdir(join(directory,path),{withFileTypes:true})){
   const rel=path?path+'/'+entry.name:entry.name;
   if(entry.isDirectory())await walk(rel);
   else{
    // Only fixture-created files count; browser metadata is not part of the payload.
    if(rel.startsWith('_metadata/'))continue;
    assert.ok(expected.has(rel),'Unexpected installed file: '+rel);
    assert.deepEqual(await readFile(join(directory,rel)),expected.get(rel),'Installed bytes: '+rel);count++;
   }
  }
 }
 await walk();assert.equal(count,expected.size);
}
const libUrl='chrome-extension://'+id+'/src/library.html';
const fixtureUrl='chrome-extension://'+id+'/fixture.html';
async function library(){
 const p=await pageAt(libUrl);
 await p.locator('#category-filter .category-trigger').waitFor({timeout:30000});
 return p;
}
async function seed(lib,origin){
 const local=pathToFileURL(join(root,'local.pdf')).href;
 const now=Date.now(),shelfId='experiment-category';
 const common={tracked:true,shelfId,firstOpenedAt:now,lastOpenedAt:now,readSeconds:17,openCount:2};
 const records=[
  {...common,id:'local-pdf',url:local,type:'local',kind:'pdf',title:'Local experiment PDF',readingStatus:'reading',progress:{version:2,page:7,updatedAt:now}},
  {...common,id:'online-pdf',url:origin+'/book.pdf',type:'online',kind:'pdf',title:'Online experiment PDF',readingStatus:'finished',finishedAt:now},
  {...common,id:'web-article',url:origin+'/article',type:'online',kind:'web',title:'Experiment article',readingStatus:'unread'}
 ];
 const result=await lib.evaluate(async({records,shelfId,credential})=>{
  await chrome.storage.local.set({welcomeIntroduced:true,welcomeAuthorizationPending:false,uiTheme:'dark',uiLanguage:'en'});
  const backup={format:'weblibrary-records',schemaVersion:4,exportedAt:new Date().toISOString(),categories:[{id:shelfId,name:'Experiment category'}],records};
  const reply=await chrome.runtime.sendMessage({namespace:'weblibrary',type:'import-backup',backup});
  if(!reply?.ok)throw Error(JSON.stringify(reply));
  const {createRecordStore}=await import('./record-store.mjs');
  const {putCover}=await import('./cover-cache.mjs');
  const store=createRecordStore(chrome.storage.local);
  const {books}=await store.list();
  const local=books.find(x=>x.url===records[0].url);
  // Synthetic imported progress and cover, exercising actual product storage,
  // not claiming a live native-reader observation.
  if(!local)throw Error('Import did not persist local PDF');
  await store.update({...local,pdfMetadata:{pageCount:12}},local);
  await putCover(local.id,new Blob([Uint8Array.of(1,2,3,4,255)],{type:'image/png'}));
  await chrome.storage.local.set({swordlabAccountCredential:credential});
  return {count:books.length};
 },{records,shelfId,credential});
 assert.equal(result.count,3);
}
async function snapshot(lib){
 return lib.evaluate(async expected=>{
  const {createRecordStore}=await import('./record-store.mjs');
  const {getCoverBlob}=await import('./cover-cache.mjs');
  const {books,shelves}=await createRecordStore(chrome.storage.local).list(['shelves']);
  const local=books.find(b=>b.type==='local');
  const cover=local&&await getCoverBlob(local.id);
  const stored=await chrome.storage.local.get(['swordlabAccountCredential','uiTheme','uiLanguage']);
  const account=await chrome.runtime.sendMessage({namespace:'swordlab-account',type:'local-status'});
  return {version:chrome.runtime.getManifest().version,id:chrome.runtime.id,settings:{theme:stored.uiTheme,language:stored.uiLanguage},credentialRetained:stored.swordlabAccountCredential?.token===expected.token&&stored.swordlabAccountCredential?.expiresAt===expected.expiresAt,localAccount:account?.state,cover:cover?[...new Uint8Array(await cover.arrayBuffer())]:null,
   records:books.map(b=>({id:b.id,title:b.title,url:b.url,type:b.type,kind:b.kind,shelfId:b.shelfId,readingStatus:b.readingStatus,progress:b.progress?.page,pageCount:b.type==='local'?b.pdfMetadata?.pageCount:undefined})).sort((a,b)=>a.id.localeCompare(b.id)),shelves:shelves.slice().sort((a,b)=>a.id.localeCompare(b.id))};
 },credential);
}
function checkRetention(before,after,version){
 assert.equal(after.version,version);
 assert.deepEqual({...after,version:before.version},before);
}
async function stop(){if(context){await context.close();context=null;}}
try{
 await mkdir(directory);
 await writeFile(join(root,'local.pdf'),fixturePdf('Orna full payload'));
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const origin='http://127.0.0.1:'+server.address().port;
 bundles=await buildBundles(root,{origin,key:key.toString('base64'),token});
 record('real-builds',{from:bundles.from,to:bundles.to,oldFiles:bundles.old.files,newFiles:bundles.next.files,oldBytes:bundles.old.bytes,newBytes:bundles.next.bytes});
 portal=spawn('/usr/bin/python3',[join(here,'portal.py'),directory,ready,receipt],{stdio:'inherit'});
 for(let i=0;i<50;i++){try{await readFile(ready);break;}catch{if(i===49)throw Error('Portal not ready');await delay(100);}}
 await launch();
 const web=await pageAt(origin);await web.waitForFunction(()=>window.handleReady);
 assert.equal((await action(web,'select',{prompt:true})).version,bundles.from);
 await diskVerify(bundles.old.tree);
 record('website-wrote-full-payload',{files:bundles.old.files,bytes:bundles.old.bytes});
 const settings=await pageAt((edge?'edge':'chrome')+'://extensions/');
 await settings.waitForFunction(()=>typeof chrome.developerPrivate?.updateProfileConfiguration==='function');
 await settings.evaluate(()=>chrome.developerPrivate.updateProfileConfiguration({inDeveloperMode:true}));
 await settings.waitForFunction(()=>chrome.developerPrivate.getProfileConfiguration().then(c=>c.inDeveloperMode));
 const cdp=await context.newCDPSession(settings);
 const chosen=await cdp.send('Runtime.evaluate',{expression:'chrome.developerPrivate.loadUnpacked({failQuietly:true,populateError:true})',awaitPromise:true,returnByValue:true,userGesture:true});
 assert.ok(!chosen.exceptionDetails,JSON.stringify(chosen.exceptionDetails));assert.ok(!chosen.result.value,JSON.stringify(chosen.result.value));
 await settings.waitForFunction(id=>chrome.developerPrivate.getExtensionsInfo({includeDisabled:true,includeTerminated:true}).then(xs=>xs.some(x=>x.id===id&&x.state==='ENABLED')),id);
 await settings.close();
 let lib=await library();await seed(lib,origin);
 const before=await snapshot(lib);
 assert.equal(before.version,bundles.from);assert.equal(before.id,id);assert.equal(before.records.length,3);
 assert.equal(before.records.find(b=>b.type==='local')?.progress,7);assert.equal(before.records.find(b=>b.type==='local')?.pageCount,12);assert.equal(before.localAccount,'signed-in');assert.equal(before.credentialRetained,true);
 assert.deepEqual(before.cover,[1,2,3,4,255]);
 record('product-data-before',{records:before.records.length,localPage:7,category:true,cover:true,settings:before.settings,syntheticCredentialRetained:true});
 const updater=await pageAt(fixtureUrl);await updater.waitForFunction(()=>window.handleReady);
 assert.deepEqual(await action(updater,'inspect'),{stored:false});
 await action(updater,'select',{prompt:true});
 try{await action(updater,'update');}catch(error){if(!updater.isClosed())throw error;}
 await diskVerify(bundles.next.tree);
 record('extension-wrote-full-upgrade',{files:bundles.next.files,bytes:bundles.next.bytes});
 if(!updater.isClosed())await updater.locator('#reload').click({timeout:3000}).catch(()=>{});
 let after;
 for(let i=0;i<30;i++){
  try{lib=await library();after=await snapshot(lib);if(after.version===bundles.to)break;await lib.close();}catch{}
  await delay(500);
 }
 checkRetention(before,after,bundles.to);record('reload-retention',{version:after.version,idStable:true,records:after.records.length,cover:true,settings:after.settings,syntheticCredentialRetained:true});
 await stop();await launch();
 lib=await library();const restarted=await snapshot(lib);checkRetention(before,restarted,bundles.to);
 const reopened=await pageAt(fixtureUrl);await reopened.waitForFunction(()=>window.handleReady);
 const handle=await action(reopened,'inspect');assert.equal(handle.stored,true);
 if(handle.permission!=='granted')assert.equal((await action(reopened,'authorize',{prompt:true})).permission,'granted');
 record('restart-retention',{version:restarted.version,handleStored:true,permissionBeforeReauthorization:handle.permission,records:restarted.records.length,cover:true,syntheticCredentialRetained:true});
 report.result='passed';
}catch(e){report.error=String(e);console.error(e);process.exitCode=1;}
finally{
 if(process.env.ORNA_FS_REPORT)await writeFile(process.env.ORNA_FS_REPORT,JSON.stringify(report,null,2));
 console.log('REPORT',JSON.stringify(report));
 await stop();portal?.kill();server.closeAllConnections();await new Promise(r=>server.close(r));await rm(root,{recursive:true,force:true});
}
