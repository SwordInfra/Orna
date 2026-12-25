import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';

// Use the same current code on both sides of the reload. Only the disposable
// unpacked fixture's patch number changes. Signed CRX transport has its own CI.
export function fixtureUpgradeVersion(version){
  assert.match(version,/^\d+\.\d+\.\d+$/);
  const parts=version.split('.').map(Number);
  assert.ok(parts.every(n=>n<=65535)&&parts[2]<65535);
  parts[2]++;
  return parts.join('.');
}
export async function activateUnpackedUpgrade({payload,lib,manager,wait}){
  const manifestPath=join(payload,'manifest.json'),markerPath=join(payload,'installed-version.json');
  const manifest=JSON.parse(await readFile(manifestPath,'utf8'));
  const marker=JSON.parse(await readFile(markerPath,'utf8'));
  const installed=await lib.evaluate(()=>({id:chrome.runtime.id,version:chrome.runtime.getManifest().version}));
  assert.ok(manifest.key,'fixture identity required');
  assert.equal(marker.version,manifest.version,'fixture marker must match manifest');
  assert.equal(installed.version,manifest.version,'browser must be running this build');
  const version=fixtureUpgradeVersion(installed.version);
  await writeFile(manifestPath,JSON.stringify({...manifest,version}));
  await writeFile(markerPath,JSON.stringify({version}));
  // Let the command finish before its own extension context is closed.
  await lib.evaluate(()=>{setTimeout(()=>chrome.runtime.reload(),100);});
  await wait(()=>manager.evaluate(async({id,version})=>{
    const list=await chrome.developerPrivate.getExtensionsInfo({includeDisabled:true,includeTerminated:true});
    return list.some(item=>item.id===id&&item.state==='ENABLED'&&item.version===version);
  },{id:installed.id,version}),'updated fixture registered and enabled',45000);
  return version;
}

export function verifyPermissionRetention(before,after){
  const sorted=p=>({permissions:[...p.permissions].sort(),origins:[...p.origins].sort()});
  assert.deepEqual(sorted(after),sorted(before),'permissions must survive update or restart');
}

export function verifyUpgradeRetention(before,after,version,{signedInOff=false}={}){
  assert.equal(version,fixtureUpgradeVersion(before.version),'fixture update required');
  assert.equal(after.version,version);
  assert.match(before.id,/^[a-p]{32}$/);
  assert.equal(after.id,before.id);
  assert.equal(before.fileAccess,true);
  assert.equal(after.fileAccess,true);
  assert.equal(before.signedOut,!signedInOff);
  assert.equal(after.signedOut,!signedInOff);
  if(signedInOff){
    assert.ok(before.off?.account);
    assert.equal(before.off.credentialRetained,true);
    assert.equal(before.off.disabled,true);
    assert.equal(before.off.storageDisabled,true);
    assert.equal(before.off.settings.sync_mode,'off');
    assert.deepEqual(after.off,before.off,'Off login and settings must survive upgrade');
  }
  assert.equal(before.books.length,3);
  assert.equal(new Set(before.books.map(b=>b.id)).size,3);
  const local=before.books.find(b=>b.kind==='pdf'&&b.type==='local');
  assert.equal(local?.page,7);
  assert.equal(local?.pageCount,12);
  assert.match(local?.coverHash||'',/^[a-f0-9]{64}$/);
  assert.ok(before.books.some(b=>b.kind==='pdf'&&b.type==='online'&&b.readingStatus==='finished'));
  assert.ok(before.books.some(b=>b.kind==='web'&&b.readingStatus==='unread'));
  assert.equal(local.readingStatus,'reading');
  assert.ok(before.books.every(b=>b.shelfId===local.shelfId));
  assert.ok(before.shelves.some(s=>s.id===local.shelfId));
  verifyPermissionRetention(before.permissions,after.permissions);
  for(const key of ['shelves','books'])assert.deepEqual(after[key],before[key],key+' must survive upgrade');
}
