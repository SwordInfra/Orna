import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, rename, cp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';

const root=await mkdtemp(join(tmpdir(),'orna-installer-browser-'));
const extension=join(root,'Extension');
const profile=join(root,'Profile');
let context;
try{
  execFileSync(process.execPath,['scripts/build-installer-payload.mjs',extension]);
  const expected=(await readFile('installer/macos/extension-id.txt','utf8')).trim();
  async function launch(){
    context=await chromium.launchPersistentContext(profile,{
      channel:'chromium',headless:true,locale:'en-US',
      ignoreDefaultArgs:['--disable-extensions'],
      args:['--disable-extensions-except='+extension,'--load-extension='+extension]
    });
    const worker=context.serviceWorkers()[0]||await context.waitForEvent('serviceworker',{timeout:15000});
    assert.equal(new URL(worker.url()).host,expected);
    await worker.evaluate(async()=>{while(!(await chrome.storage.local.get('welcomeIntroduced')).welcomeIntroduced)await new Promise(r=>setTimeout(r,50));await chrome.storage.local.set({welcomeAuthorizationPending:false});});
    // Direct installation requires Developer mode. A command-line load
    // alone bypasses this gate only at startup; runtime.reload() does not.
    const manager=await context.newPage();
    await manager.goto('chrome://extensions/');
    await manager.locator('#devMode').waitFor();
    if(!(await manager.locator('#devMode').evaluate(el=>el.checked)))await manager.locator('#devMode').click();
    await manager.waitForFunction(()=>document.querySelector('extensions-manager').shadowRoot.querySelector('extensions-toolbar').shadowRoot.querySelector('#devMode').checked);
    await manager.close();
    const page=await context.newPage();
    await page.goto('chrome-extension://'+expected+'/src/library.html');
    await page.locator('#category-filter .category-trigger').waitFor();
    return page;
  }
  const current=JSON.parse(await readFile(join(extension,'manifest.json'),'utf8'));
  const next=join(root,'Next');
  await cp(extension,next,{recursive:true});
  // Simulate an older direct build that already has the reload watcher.
  const old={...current,version:'0.0.0'};
  await writeFile(join(extension,'manifest.json'),JSON.stringify(old));
  await writeFile(join(extension,'installed-version.json'),JSON.stringify({version:old.version}));
  let page=await launch();
  await page.evaluate(async target=>{
    await chrome.storage.local.set({installerUpgradeProbe:'retained'});
    const {createUpdateResume}=await import(chrome.runtime.getURL('src/update-resume.mjs'));
    await createUpdateResume(chrome).prepare(target,{url:location.href,tab:await chrome.tabs.getCurrent()});
  },current.version);
  assert.equal(await page.evaluate(()=>chrome.runtime.getManifest().version),old.version);
  // Replace the installed files without changing the directory or extension ID.
  await rename(extension,join(root,'Old'));
  await rename(next,extension);
  const originalWorker=context.serviceWorkers().find(w=>new URL(w.url()).host===expected);
  assert.ok(originalWorker);
  // Trigger the same alarm that the background worker polls in production.
  await page.evaluate(()=>chrome.alarms.create('orna-installed-update',{when:Date.now()+100}));
  // A reload destroys the original service worker and all extension pages.
  // Wait for its observable teardown instead of polling a stale worker handle.
  const deadline=Date.now()+45000;
  while(context.serviceWorkers().includes(originalWorker)&&Date.now()<deadline)await delay(100);
  assert.ok(!context.serviceWorkers().includes(originalWorker),'old worker must terminate after automatic reload');
  // Do not open a new page in the test. The new runtime must restore the
  // initiating library automatically and render the success confirmation.
  const activationDeadline=Date.now()+25000;
  let probe;
  while(!probe&&Date.now()<activationDeadline){
    for(const candidate of context.pages()){
      if(!candidate.url().endsWith('/src/library.html'))continue;
      try{
        if(await candidate.evaluate(()=>chrome.runtime.getManifest().version)===current.version&&
           await candidate.locator('#add-toast').isVisible()&&
           (await candidate.locator('#add-toast').textContent()).includes(current.version)){
          probe=candidate;break;
        }
      }catch{}
    }
    if(!probe)await delay(100);
  }
  assert.ok(probe,'the new runtime must reopen the library and show the actual upgraded version without a user click');
  await probe.locator('#category-filter .category-trigger').waitFor();
  const activated=await probe.evaluate(async()=>({
    version:chrome.runtime.getManifest().version,
    ...(await chrome.storage.local.get(['installerUpgradeProbe','ornaDirectReloadAttempt']))
  }));
  assert.equal(activated.version,current.version,'new version must be active without restarting Chromium');
  assert.equal(activated.ornaDirectReloadAttempt,old.version+'->'+current.version,'the installed-version watcher must have requested reload');
  assert.equal(activated.installerUpgradeProbe,'retained');
  await context.close();context=undefined;
  page=await launch();
  assert.equal(await page.evaluate(async()=> (await chrome.storage.local.get('installerUpgradeProbe')).installerUpgradeProbe),'retained');
  console.log('PASS: automatic reload, automatic library recovery, success confirmation, stable extension ID and browser storage');
}finally{
  await context?.close();
  await rm(root,{recursive:true,force:true});
}
