import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyUpgradeRetention,fixtureUpgradeVersion,activateUnpackedUpgrade} from './upgrade-retention-evidence.mjs';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const before={version:'1.2.3',id:'a'.repeat(32),fileAccess:true,permissions:{permissions:['storage','tabs'],origins:['file:///*']},shelves:[{id:'s',name:'Upgrade'}],books:[
  {id:'p',kind:'pdf',type:'local',url:'file:///fixture.pdf',title:'PDF',shelfId:'s',readingStatus:'reading',page:7,pageCount:12,coverHash:'a'.repeat(64)},
  {id:'o',kind:'pdf',type:'online',url:'https://example.test/book.pdf',title:'Online',shelfId:'s',readingStatus:'finished'},
  {id:'w',kind:'web',url:'https://example.test/article',title:'Web',shelfId:'s',readingStatus:'unread'}
],signedOut:true};
const after={...structuredClone(before),version:'1.2.4'};
test('upgrade verifies real data and rejects missing or changed retention fields',()=>{
  verifyUpgradeRetention(before,after,'1.2.4');
  for(const mutate of [
    x=>x.id='b'.repeat(32), x=>x.version=before.version,x=>x.permissions.origins.push('https://other.test/*'),x=>x.permissions.origins.pop(),x=>x.fileAccess=false,
    x=>x.permissions.permissions.pop(),x=>x.books.pop(),x=>x.books[0].page=1,x=>x.books[0].pageCount=1,
    x=>delete x.books[0].coverHash,x=>x.books[0].title='lost',x=>x.books[1].readingStatus='unread',x=>x.shelves[0].name='lost'
  ]){const broken=structuredClone(after);mutate(broken);assert.throws(()=>verifyUpgradeRetention(before,broken,'1.2.4'));}
  const empty=structuredClone(before);empty.books=[];assert.throws(()=>verifyUpgradeRetention(empty,{...after,books:[]},'1.2.4'));
});
test('signed-in Off retention requires original login and unchanged disabled settings',()=>{
  const a={...structuredClone(before),signedOut:false,off:{account:'account-hash',credentialRetained:true,settings:{sync_mode:'off',sync_local_pdfs:false,store_online_pdfs:false,online_pdf_preference:'source',updated_at:1},disabled:true,storageDisabled:true}};
  const b={...structuredClone(a),version:'1.2.4'};
  verifyUpgradeRetention(a,b,'1.2.4',{signedInOff:true});
  for(const mutate of [x=>x.signedOut=true,x=>x.off.credentialRetained=false,x=>x.off.account='changed',x=>x.off.disabled=false,x=>x.off.storageDisabled=false,x=>x.off.settings.sync_mode='orna_cloud',x=>x.off.settings.updated_at++]){const bad=structuredClone(b);mutate(bad);assert.throws(()=>verifyUpgradeRetention(a,bad,'1.2.4',{signedInOff:true}));}
  assert.throws(()=>verifyUpgradeRetention(a,b,'1.2.4'));
});

test('fixture updates the current build and requires the enabled browser registration',async t=>{
  const payload=await mkdtemp(join(tmpdir(),'orna-update-'));
  t.after(()=>rm(payload,{recursive:true,force:true}));
  const path=join(payload,'manifest.json'),marker=join(payload,'installed-version.json');
  const manifest={version:'1.2.3',key:'stable-key',permissions:['tabs','storage']};
  const id='a'.repeat(32),version=fixtureUpgradeVersion(manifest.version);
  await writeFile(path,JSON.stringify(manifest));
  let reloads=0,registered;
  const chrome={
    runtime:{id,getManifest:()=>manifest,reload:()=>{reloads++;}},
    developerPrivate:{getExtensionsInfo:async()=>[registered]}
  };
  const page={evaluate:(fn,arg)=>runInNewContext('('+fn.toString()+')(arg)',{chrome,arg,setTimeout:fn=>fn()})};
  const wait=async check=>{
    assert.equal(reloads,1);
    registered={id,state:'ENABLED',version:manifest.version};
    assert.equal(await check(),false);
    registered={id,state:'DISABLED',version};
    assert.equal(await check(),false);
    registered={id:'b'.repeat(32),state:'ENABLED',version};
    assert.equal(await check(),false);
    registered={id,state:'ENABLED',version};
    assert.equal(await check(),true);
  };
  const update=()=>activateUnpackedUpgrade({payload,lib:page,manager:page,wait});
  await writeFile(marker,JSON.stringify({version:'1.2.1'}));
  await assert.rejects(update(),/marker/);
  assert.equal(reloads,0);
  await writeFile(marker,JSON.stringify({version:manifest.version}));
  assert.equal(await update(),'1.2.4');
  assert.deepEqual(JSON.parse(await readFile(path,'utf8')),{...manifest,version});
  assert.deepEqual(JSON.parse(await readFile(marker,'utf8')),{version});
  await assert.rejects(update(),/running this build/);
  assert.equal(reloads,1);
});
