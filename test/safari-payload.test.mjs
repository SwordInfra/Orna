import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';

test('Safari development payload derives from the common runtime without Chromium-only permissions or native host',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'orna-safari-'));
  try{
    const dest=join(dir,'extension');
    execFileSync(process.execPath,['scripts/build-safari-payload.mjs',dest]);
    const manifest=JSON.parse(await readFile(join(dest,'manifest.json')));
    const original=JSON.parse(await readFile('manifest.json'));
    assert.equal(manifest.version,original.version);
    assert.deepEqual(manifest.background,{page:'src/browser/safari-background.html',persistent:false});
    assert.deepEqual(original.background,{service_worker:'src/background.js',type:'module'});
    assert.match(await readFile(join(dest,manifest.background.page),'utf8'),/type="module" src="..\/background.js"/);
    assert.equal(manifest.minimum_chrome_version,undefined);
    assert.equal(manifest.key,undefined);
    for(const permission of ['idle','offscreen','identity','nativeMessaging'])assert.ok(!manifest.permissions.includes(permission));
    for(const permission of ['tabs','storage','alarms','scripting','activeTab'])assert.ok(manifest.permissions.includes(permission));
    assert.ok(manifest.host_permissions.includes('file:///*'));
    assert.deepEqual(manifest.host_permissions,original.host_permissions);
    assert.deepEqual(manifest.optional_host_permissions,original.optional_host_permissions);
    assert.deepEqual((await readdir(dest)).sort(),['_locales','manifest.json','src','vendor']);
    for(const path of ['src/background.js','src/popup.html','src/browser/safari-content.bundle.js','vendor/pdf.mjs','vendor/pdf.worker.mjs'])assert.ok((await readFile(join(dest,path))).length);
    assert.throws(()=>execFileSync(process.execPath,['scripts/build-safari-payload.mjs',dest],{stdio:'pipe'}));
  }finally{await rm(dir,{recursive:true,force:true});}
});
