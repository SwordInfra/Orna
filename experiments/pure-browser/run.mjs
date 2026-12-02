import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {spawn,execFileSync} from 'node:child_process';
import {generateKeyPairSync,createHash,randomUUID} from 'node:crypto';
import {homedir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {chromium} from 'playwright';

const here=dirname(fileURLToPath(import.meta.url));
const executablePath=process.env.ORNA_FS_BROWSER;
const root=await mkdtemp(join(homedir(),'orna-fs-experiment-'));
const directory=join(root,'Orna'),profile=join(root,'profile'),receipt=join(root,'chooser.log'),ready=join(root,'portal.ready');
const key=generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({type:'spki',format:'der'});
const id=createHash('sha256').update(key).digest('hex').slice(0,32).replace(/[0-9a-f]/g,n=>String.fromCharCode(97+parseInt(n,16)));
const manifest={manifest_version:3,name:'Orna browser-only experiment',version:'0.0.1',key:key.toString('base64'),permissions:['storage']};
const token=randomUUID();
const fixture={...Object.fromEntries(await Promise.all(['fixture.html','files.mjs','page.mjs'].map(async name=>[name,await readFile(join(here,name),'utf8')]))),'version.mjs':'export default "v1";\n','installation-token.txt':token,'manifest.json':JSON.stringify(manifest)};
const report={browser:executablePath?execFileSync(executablePath,['--version'],{encoding:'utf8'}).trim():'Playwright Chromium',platform:process.platform,cases:[],result:'incomplete'};
const record=(name,data)=>{report.cases.push({...data,case:name});console.log(name,JSON.stringify(data));};
const server=createServer((req,res)=>{
  const name=req.url==='/'?'fixture.html':req.url.slice(1);
  if(name==='payload.json'){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(fixture));}
  if(!['fixture.html','files.mjs','page.mjs'].includes(name)){res.statusCode=404;return res.end();}
  res.setHeader('Content-Type',name.endsWith('.html')?'text/html':'text/javascript');res.end(fixture[name]);
});
let context,portal;
async function launch(){
  context=await chromium.launchPersistentContext(profile,{executablePath,channel:executablePath?undefined:'chromium',headless:false,
    viewport:null,ignoreDefaultArgs:['--disable-extensions'],
    args:['--ozone-platform=x11','--no-sandbox','--disable-dev-shm-usage','--no-first-run','--no-default-browser-check','--disable-background-networking','--enable-unsafe-extension-debugging','--lang=en-US','--window-size=1200,850']});
}
async function pageAt(url){const page=await context.newPage();await page.goto(url);return page;}
async function action(page,id,{prompt=false}={}){
  await page.locator('#'+id).click();
  if(prompt)console.log('USER CONSENT: '+id+' — approve the native browser permission prompt in the isolated desktop if displayed.');
  await page.waitForFunction(()=>['ok','error'].includes(document.querySelector('#status').textContent),{},{timeout:90000});
  const result=JSON.parse(await page.locator('#result').textContent());
  const status=await page.locator('#status').textContent();
  record(id,{status,...result});
  assert.equal(status,'ok',JSON.stringify(result));
  return result;
}
async function inspect(page){return action(page,'inspect');}
async function stop(){if(context){await context.close();context=null;}}
try{
  await mkdir(directory);
  portal=spawn('/usr/bin/python3',[join(here,'portal.py'),directory,ready,receipt],{stdio:'inherit'});
  for(let i=0;i<50;i++){try{await readFile(ready);break;}catch{if(i===49)throw Error('Portal not ready');await delay(100);}}
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  await launch();
  const web=await pageAt(origin);
  console.log('Fixture location',directory,'origin',origin,'extension ID',id);
  await web.waitForFunction(()=>window.handleReady);
  assert.equal((await action(web,'select',{prompt:true})).version,'0.0.1');
  assert.equal(JSON.parse(await readFile(join(directory,'manifest.json'),'utf8')).version,'0.0.1');
  record('website-write',{files:Object.keys(fixture).length,verifiedOnDisk:true});
  // The private manager API is exclusively test instrumentation for the
  // real user-driven Load unpacked step; the fixture never calls it.
  const settings=await pageAt('chrome://extensions/');
  await settings.waitForFunction(()=>typeof chrome.developerPrivate?.updateProfileConfiguration==='function');
  await settings.evaluate(()=>chrome.developerPrivate.updateProfileConfiguration({inDeveloperMode:true}));
  await settings.waitForFunction(()=>chrome.developerPrivate.getProfileConfiguration().then(c=>c.inDeveloperMode));
  const cdp=await context.newCDPSession(settings);
  const chosen=await cdp.send('Runtime.evaluate',{expression:'chrome.developerPrivate.loadUnpacked({failQuietly:true,populateError:true})',awaitPromise:true,returnByValue:true,userGesture:true});
  assert.ok(!chosen.exceptionDetails,JSON.stringify(chosen.exceptionDetails));
  assert.ok(!chosen.result.value,JSON.stringify(chosen.result.value));
  await settings.waitForFunction(id=>chrome.developerPrivate.getExtensionsInfo({includeDisabled:true,includeTerminated:true}).then(xs=>xs.some(x=>x.id===id&&x.state==='ENABLED')),id);
  await settings.close();
  record('browser-registration',{id});
  const extensionUrl='chrome-extension://'+id+'/fixture.html';
  let extension=await pageAt(extensionUrl);
  await extension.waitForFunction(()=>window.handleReady);
  const before=await extension.evaluate(()=>window.runtimeInfo);
  assert.deepEqual(before,{version:'0.0.1',id,code:'v1',record:'retained'});
  assert.deepEqual(await inspect(extension),{stored:false});
  record('origin-isolation',{websiteHandleNotTransferred:true});
  assert.equal((await action(extension,'select',{prompt:true})).version,'0.0.1');
  assert.deepEqual(await action(extension,'update'),{diskVersion:'0.0.2',runtimeVersion:'0.0.1'});
  assert.equal(await readFile(join(directory,'version.mjs'),'utf8'),'export default "v2";\n');
  await extension.locator('#reload').click().catch(()=>{});
  // runtime.reload destroys extension pages. A new runtime must serve v2.
  let after;
  for(let i=0;i<25;i++){
    try{const candidate=await pageAt(extensionUrl);await candidate.waitForFunction(()=>window.handleReady,{},{timeout:3000});after=await candidate.evaluate(()=>window.runtimeInfo);if(after?.version==='0.0.2'){extension=candidate;break;}await candidate.close();}catch{}
    await delay(300);
  }
  assert.deepEqual(after,{version:'0.0.2',id,code:'v2',record:'retained'});
  record('reload-retention',after);
  const reloaded=await inspect(extension);assert.ok(reloaded.stored);
  record('reload-permission',{handleStored:reloaded.stored,permission:reloaded.permission});
  await stop();
  await launch();
  extension=await pageAt(extensionUrl);await extension.waitForFunction(()=>window.handleReady);
  const restarted=await extension.evaluate(()=>window.runtimeInfo);
  assert.deepEqual(restarted,after);
  const permissions=await inspect(extension);assert.ok(permissions.stored);
  record('browser-restart',{...restarted,handleStored:permissions.stored,permission:permissions.permission,diskVersion:permissions.version});
  if(permissions.permission!=='granted'){
    const restored=await action(extension,'authorize',{prompt:true});
    assert.equal(restored.permission,'granted');
  }
  assert.equal(await extension.evaluate(async()=>{const {loadHandle,writeFile,readFile}=await import('./files.mjs');const handle=await loadHandle();await writeFile(handle,'restart-probe.txt','written after restart');return readFile(handle,'restart-probe.txt');}),'written after restart');
  assert.equal(await readFile(join(directory,'restart-probe.txt'),'utf8'),'written after restart');
  record('restart-write',{verifiedOnDisk:true});
  report.result='passed';
}catch(e){report.error=String(e);console.error(e);process.exitCode=1;}
finally{
  if(process.env.ORNA_FS_REPORT)await writeFile(process.env.ORNA_FS_REPORT,JSON.stringify(report,null,2));
  console.log('REPORT',JSON.stringify(report));
  await stop();portal?.kill();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  await rm(root,{recursive:true,force:true});
}
