import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';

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
  let page=await launch();
  await page.evaluate(()=>chrome.storage.local.set({installerUpgradeProbe:'retained'}));
  await context.close();context=undefined;
  await rm(extension,{recursive:true});
  execFileSync(process.execPath,['scripts/build-installer-payload.mjs',extension]);
  page=await launch();
  assert.equal(await page.evaluate(async()=> (await chrome.storage.local.get('installerUpgradeProbe')).installerUpgradeProbe),'retained');
  console.log('PASS: production payload, stable extension ID and browser storage after replacement');
}finally{
  await context?.close();
  await rm(root,{recursive:true,force:true});
}
