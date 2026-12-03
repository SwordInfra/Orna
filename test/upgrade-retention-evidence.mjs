import assert from 'node:assert/strict';
import {readFile,rename} from 'node:fs/promises';
import {join} from 'node:path';
import {releaseDecision} from '../scripts/release-version.mjs';
const newer=(next,current)=>releaseDecision(next,current)==='publish';

export async function replaceUpgradePayload(installed,next,backup){
  async function inspect(path){
    const manifest=JSON.parse(await readFile(join(path,'manifest.json'),'utf8'));
    const marker=JSON.parse(await readFile(join(path,'installed-version.json'),'utf8'));
    assert.equal(marker.version,manifest.version,'marker must match real build');
    assert.ok(manifest.key,'direct distribution key required');
    return manifest;
  }
  const old=await inspect(installed),candidate=await inspect(next);
  assert.equal(candidate.key,old.key,'extension identity must be stable');
  assert.ok(newer(candidate.version,old.version),'candidate must be newer');
  await rename(installed,backup);
  try{await rename(next,installed);}catch(error){await rename(backup,installed);throw error;}
  return {from:old.version,to:candidate.version};
}

// The historical unpacked updater must remain alive until it observes the
// replacement. Worker target disappearance alone also occurs on MV3 idle.
export async function activateUnpackedUpgrade({attachWorker,replacePayload,trigger,registered,wait,detachWorker}){
  const worker=await attachWorker();
  try{
    const versions=await replacePayload();
    await trigger();
    await wait(async()=>{
      const info=await registered();
      return info?.state==='ENABLED'&&info.version===versions.to;
    },'new extension version registered',45000);
    return versions;
  }finally{
    await detachWorker(worker);
  }
}

// Chromium may serialize a granted <all_urls> as just that pattern or
// expand its HTTP and HTTPS aliases after restarting the profile. Those
// two exact patterns add no authority when <all_urls> is already present.
// Keep every other origin (including file and named hosts) and API grant
// in the comparison; neither a lost grant nor a new grant is acceptable.
function normalizedPermissions(value){
  const origins=[...value.origins];
  return {...value,permissions:[...value.permissions].sort(),origins:origins.filter(origin=>!origins.includes('<all_urls>')||!['http://*/*','https://*/*'].includes(origin)).sort()};
}
export function verifyPermissionRetention(before,after){
  assert.deepEqual(normalizedPermissions(after),normalizedPermissions(before),'permissions must survive upgrade or restart');
}

export function verifyUpgradeRetention(before,after,version,{signedInOff=false}={}){
  assert.ok(newer(version,before.version),'real upgrade required');
  assert.equal(after.version,version);
  assert.equal(after.reloadAttempt,before.version+'->'+version,'automatic reload evidence');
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

export function verifyNativeResume(source,page,proof){
  const expected=new URL(source);expected.hash='page='+page;
  assert.equal(proof.url,expected.href,'resume must open exact fixture and page fragment');
  assert.equal(proof.nativePage,page,'native reader must restore actual page');
  assert.equal(proof.storedPage,page,'resume must preserve persisted progress');
}
