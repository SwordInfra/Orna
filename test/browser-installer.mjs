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
  await page.evaluate(()=>chrome.storage.local.set({installerUpgradeProbe:'retained'}));
  assert.equal(await page.evaluate(()=>chrome.runtime.getManifest().version),old.version);
  // Replace the installed files without changing the directory or extension ID.
  await rename(extension,join(root,'Old'));
  await rename(next,extension);
  // Trigger the same alarm that the background worker polls in production.
  await page.evaluate(()=>chrome.alarms.create('reading-tick',{when:Date.now()+100}));
  const deadline=Date.now()+45000;
  let reloaded=false;
  while(Date.now()<deadline){
    const worker=context.serviceWorkers().find(w=>new URL(w.url()).host===expected);
    if(worker){
      try{
        if(await worker.evaluate(()=>chrome.runtime.getManifest().version)===current.version){reloaded=true;break;}
      }catch{}
    }
    await delay(250);
  }
  assert.ok(reloaded,'running extension must reload to the new installed version');
  await context.close();context=undefined;
  page=await launch();
  assert.equal(await page.evaluate(async()=> (await chrome.storage.local.get('installerUpgradeProbe')).installerUpgradeProbe),'retained');
  console.log('PASS: automatic reload after replacement, stable extension ID and browser storage');
}finally{
  await context?.close();
  await rm(root,{recursive:true,force:true});
}
