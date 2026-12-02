import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm,readdir} from 'node:fs/promises';
import {createServer} from 'node:http';
import {spawn,execFileSync} from 'node:child_process';
import {generateKeyPairSync,createHash,randomUUID} from 'node:crypto';
import {homedir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright';
import {buildBundles} from './build-bundles.mjs';
const here=dirname(fileURLToPath(import.meta.url));
const executablePath=process.env.ORNA_FS_BROWSER;
const browserVersion=executablePath?execFileSync(executablePath,['--version'],{encoding:'utf8'}).trim():'Playwright Chromium';
const edge=/Microsoft Edge/i.test(browserVersion);
const root=await mkdtemp(join(homedir(),'orna-fs-full-'));
const directory=join(root,'Orna'),profile=join(root,'profile'),receipt=join(root,'chooser.log'),ready=join(root,'portal.ready');
const key=generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({type:'spki',format:'der'});
const id=createHash('sha256').update(key).digest('hex').slice(0,32).replace(/[0-9a-f]/g,n=>String.fromCharCode(97+parseInt(n,16)));
const token=randomUUID();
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
 const completion=page.waitForFunction(()=>['ok','error'].includes(document.querySelector('#status').textContent),{},{timeout,polling:250});
 try{
  if(prompt){
   console.log('USER CONSENT',name,'— approve the isolated browser permission prompt');
   if(process.env.ORNA_FS_AUTO_CONSENT==='1'){
    helper=spawn('/usr/bin/python3',[join(here,'consent.py'),'allow'],{stdio:'inherit'});
    const invoked=new Promise((resolve,reject)=>{
     helper.once('error',reject);
     helper.once('exit',code=>code===0?resolve():reject(Error('Native permission helper failed: '+code)));
    });
    // Successful invocation is NOT a grant. The page must acknowledge it.
    // If the page finishes without a prompt, stop the unused helper.
    await Promise.race([completion,invoked]);
   }
  }
  await completion;
 }catch(error){
  console.error('Action failed:',name,await page.locator('#status').textContent({timeout:1000}).catch(()=>null));
  if(process.env.ORNA_FS_REPORT){
   await page.screenshot({path:process.env.ORNA_FS_REPORT+'.png',timeout:2000}).catch(()=>{});
  }
  throw error;
 }finally{helper?.kill();completion.catch(()=>{});}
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
const fixtureUrl='chrome-extension://'+id+'/fixture.html';
async function runtime(page){
 return page.evaluate(()=>({version:chrome.runtime.getManifest().version,id:chrome.runtime.id,nativeMessaging:chrome.runtime.getManifest().permissions.includes('nativeMessaging')}));
}
async function probe(){
 const p=await pageAt(fixtureUrl);
 await p.waitForFunction(()=>window.handleReady);
 return p;
}
async function stop(){if(context){await context.close();context=null;}}
try{
 await mkdir(directory);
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
 const updater=await probe();
 const before=await runtime(updater);
 assert.deepEqual(before,{version:bundles.from,id,nativeMessaging:false});
 record('installed-runtime',before);
 assert.deepEqual(await action(updater,'inspect'),{stored:false});
 await action(updater,'select',{prompt:true});
 try{await action(updater,'update');}catch(error){if(!updater.isClosed())throw error;}
 await diskVerify(bundles.next.tree);
 record('extension-wrote-full-upgrade',{files:bundles.next.files,bytes:bundles.next.bytes});
 if(!updater.isClosed())await updater.locator('#reload').click({timeout:3000}).catch(()=>{});
 let after;
 for(let i=0;i<30;i++){
  try{const page=await probe();after=await runtime(page);await page.close();if(after.version===bundles.to)break;}catch{}
  await delay(500);
 }
 assert.deepEqual(after,{...before,version:bundles.to});
 record('upgraded-runtime',after);
 await stop();await launch();
 const reopened=await probe();
 assert.deepEqual(await runtime(reopened),after);
 const handle=await action(reopened,'inspect');assert.equal(handle.stored,true);
 if(handle.permission!=='granted')assert.equal((await action(reopened,'authorize',{prompt:true})).permission,'granted');
 record('restart-upgrade-readiness',{version:after.version,idStable:true,handleStored:true,permissionBeforeReauthorization:handle.permission});
 report.result='passed';
}catch(e){report.error=String(e);console.error(e);process.exitCode=1;}
finally{
 if(process.env.ORNA_FS_REPORT)await writeFile(process.env.ORNA_FS_REPORT,JSON.stringify(report,null,2));
 console.log('REPORT',JSON.stringify(report));
 await stop();portal?.kill();server.closeAllConnections();await new Promise(r=>server.close(r));await rm(root,{recursive:true,force:true});
}
