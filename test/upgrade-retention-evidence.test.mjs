import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyUpgradeRetention,replaceUpgradePayload,activateUnpackedUpgrade} from './upgrade-retention-evidence.mjs';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
const before={version:'0.0.48',id:'a'.repeat(32),fileAccess:true,permissions:{permissions:['storage','activeTab'],origins:['file:///*']},shelves:[{id:'s',name:'Upgrade'}],books:[
  {id:'p',kind:'pdf',type:'local',url:'file:///fixture.pdf',title:'PDF',shelfId:'s',readingStatus:'reading',page:7,pageCount:12,coverHash:'a'.repeat(64)},
  {id:'o',kind:'pdf',type:'online',url:'https://example.test/book.pdf',title:'Online',shelfId:'s',readingStatus:'finished'},
  {id:'w',kind:'web',url:'https://example.test/article',title:'Web',shelfId:'s',readingStatus:'unread'}
],signedOut:true};
const after={...structuredClone(before),version:'0.0.49',reloadAttempt:'0.0.48->0.0.49'};
test('upgrade verifies real data and rejects missing or changed retention fields',()=>{
  verifyUpgradeRetention(before,after,'0.0.49');
  for(const mutate of [
    x=>x.id='b'.repeat(32), x=>x.version='0.0.48',x=>delete x.reloadAttempt,x=>x.fileAccess=false,
    x=>x.permissions.permissions.pop(),x=>x.books.pop(),x=>x.books[0].page=1,x=>x.books[0].pageCount=1,
    x=>delete x.books[0].coverHash,x=>x.books[0].title='lost',x=>x.books[1].readingStatus='unread',x=>x.shelves[0].name='lost'
  ]){const broken=structuredClone(after);mutate(broken);assert.throws(()=>verifyUpgradeRetention(before,broken,'0.0.49'));}
  const empty=structuredClone(before);empty.books=[];assert.throws(()=>verifyUpgradeRetention(empty,{...after,books:[]},'0.0.49'));
});
test('replace authentic payload only after version and identity validation',async()=>{
  const root=await mkdtemp(join(tmpdir(),'orna-upgrade-ut-'));
  try{
    const installed=join(root,'installed'),next=join(root,'next'),backup=join(root,'backup');
    async function payload(path,version,key,marker=version){
      await mkdir(path,{recursive:true});
      await writeFile(join(path,'manifest.json'),JSON.stringify({version,key}));
      await writeFile(join(path,'installed-version.json'),JSON.stringify({version:marker}));
    }
    await payload(installed,'0.0.48','stable-key');await payload(next,'0.0.49','wrong-key');
    await assert.rejects(replaceUpgradePayload(installed,next,backup));
    await payload(next,'0.0.49','stable-key','0.0.48');
    await assert.rejects(replaceUpgradePayload(installed,next,backup));
    await payload(next,'0.0.48','stable-key');
    await assert.rejects(replaceUpgradePayload(installed,next,backup));
    await payload(next,'0.0.49','stable-key');
    assert.deepEqual(await replaceUpgradePayload(installed,next,backup),{from:'0.0.48',to:'0.0.49'});
    assert.equal(JSON.parse(await readFile(join(backup,'manifest.json'))).version,'0.0.48');
  }finally{await rm(root,{recursive:true,force:true});}
});
test('native resume evidence requires the exact local document and actual page',async()=>{
  const {verifyNativeResume}=await import('./upgrade-retention-evidence.mjs');
  const proof={url:'file:///fixture.pdf#page=7',nativePage:7,storedPage:7};
  verifyNativeResume('file:///fixture.pdf',7,proof);
  for(const bad of [{...proof,url:'file:///other.pdf#page=7'},{...proof,url:'file:///fixture.pdf#page=1'},{...proof,nativePage:1},{...proof,storedPage:1}]){
    assert.throws(()=>verifyNativeResume('file:///fixture.pdf',7,bad));
  }
});
test('signed-in Off retention requires original login and unchanged disabled settings',()=>{
  const a={...structuredClone(before),signedOut:false,off:{account:'account-hash',credentialRetained:true,settings:{sync_mode:'off',sync_local_pdfs:false,store_online_pdfs:false,online_pdf_preference:'source',updated_at:1},disabled:true,storageDisabled:true}};
  const b={...structuredClone(a),version:'0.0.49',reloadAttempt:'0.0.48->0.0.49'};
  verifyUpgradeRetention(a,b,'0.0.49',{signedInOff:true});
  for(const mutate of [x=>x.signedOut=true,x=>x.off.credentialRetained=false,x=>x.off.account='changed',x=>x.off.disabled=false,x=>x.off.storageDisabled=false,x=>x.off.settings.sync_mode='orna_cloud',x=>x.off.settings.updated_at++]){const bad=structuredClone(b);mutate(bad);assert.throws(()=>verifyUpgradeRetention(a,bad,'0.0.49',{signedInOff:true}));}
  assert.throws(()=>verifyUpgradeRetention(a,b,'0.0.49'));
});

test('upgrade pins the historical worker through payload swap and waits for registered candidate, not worker disappearance',async()=>{
 const events=[],versions={from:'0.0.48',to:'0.0.61'};
 let polls=0;
 const result=await activateUnpackedUpgrade({
  attachWorker:async()=>{events.push('attach');return 'session';},
  replacePayload:async()=>{events.push('replace');return versions;},
  trigger:async()=>{events.push('alarm');},
  registered:async()=>{events.push('registry');return ++polls===1?{state:'ENABLED',version:versions.from}:{state:'ENABLED',version:versions.to};},
  wait:async predicate=>{assert.equal(await predicate(),false);assert.ok(await predicate());},
  detachWorker:async session=>{assert.equal(session,'session');events.push('detach');}
 });
 assert.deepEqual(result,versions);
 assert.deepEqual(events,['attach','replace','alarm','registry','registry','detach']);
});

test('upgrade rejects a disabled or missing candidate and always detaches the worker',async()=>{
 let detached=false;
 await assert.rejects(activateUnpackedUpgrade({
  attachWorker:async()=>1,replacePayload:async()=>({from:'0.0.48',to:'0.0.61'}),trigger:async()=>{},
  registered:async()=>({state:'DISABLED',version:'0.0.61'}),
  wait:async predicate=>{assert.equal(await predicate(),false);throw Error('registration timed out');},
  detachWorker:async()=>{detached=true;}
 }),/registration timed out/);
 assert.ok(detached);
});

test('Chrome all-URLs permission aliases do not change effective grants across restart',()=>{
  const a=structuredClone(before),b=structuredClone(after);
  a.permissions.origins.push('<all_urls>','https://example.test/*');
  b.permissions.origins.push('<all_urls>','http://*/*','https://*/*','https://example.test/*');
  verifyUpgradeRetention(a,b,'0.0.49');
  verifyUpgradeRetention({...b,version:a.version}, {...a,version:b.version,reloadAttempt:b.reloadAttempt},'0.0.49');
  // Never hide the loss of a broad grant, a named host, file access,
  // or an API permission. A genuinely new grant must fail too.
  for(const mutate of [
    p=>p.origins=p.origins.filter(x=>x!=='<all_urls>'),
    p=>p.origins=p.origins.filter(x=>x!=='https://example.test/*'),
    p=>p.origins=p.origins.filter(x=>x!=='file:///*'),
    p=>p.permissions=p.permissions.filter(x=>x!=='activeTab'),
    p=>p.origins.push('https://other.test/*')
  ]){
    const changed=structuredClone(b);mutate(changed.permissions);
    assert.throws(()=>verifyUpgradeRetention(a,changed,'0.0.49'),/permissions/);
  }
  const noBroad=structuredClone(before),expanded=structuredClone(after);
  expanded.permissions.origins.push('http://*/*','https://*/*');
  assert.throws(()=>verifyUpgradeRetention(noBroad,expanded,'0.0.49'),/permissions/);
});
