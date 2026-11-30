import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';
import { JSDOM } from 'jsdom';
import { installAbout, installSettings } from '../src/about.mjs';

const json = async path => JSON.parse(await readFile(path,'utf8'));
test('release version is valid and consistent in manifest and npm metadata without changing the existing extension ID',async()=>{
  const [manifest,pkg,lock]=await Promise.all(['manifest.json','package.json','package-lock.json'].map(json));
  assert.match(manifest.version,/^\d+\.\d+\.\d+$/);
  assert.equal(pkg.version,manifest.version);
  assert.equal(lock.version,manifest.version);
  assert.equal(lock.packages[''].version,manifest.version);
  assert.equal(manifest.key,undefined);
});
test('about appears in both interfaces, uses the runtime version and provides real support and local documents',async()=>{
  for(const path of ['src/popup.html','src/library.html']){
    const doc=new JSDOM(await readFile(path,'utf8')).window.document;
    const entry=doc.querySelector('#open-about');
    assert.ok(entry);
    assert.equal(entry.textContent.trim(),'关于');
    assert.ok(entry.closest('header'));
    assert.equal(doc.querySelector('#open-settings').textContent.trim(),'设置');
    assert.ok(doc.querySelector('#open-settings').closest('header'));
    assert.equal(doc.querySelectorAll('.top-tab').length,2);
    const dialog=installAbout(doc,{version:'9.8.7'});
    assert.equal(doc.querySelector('[data-about-version]'),null);
    assert.equal(dialog.querySelector('.about-version').textContent,'VERSION 9.8.7');
    assert.match(dialog.textContent,/SwordLab/);
    assert.equal(dialog.querySelector('[data-cover-authorization]'),null);
    assert.equal(dialog.querySelector('#ui-language'),null);
    const settings=installSettings(doc);
    assert.equal(installSettings(doc),settings);
    assert.ok(settings.querySelector('#ui-language'));
    assert.match(settings.querySelector('[data-cover-authorization]').textContent,/访问权限/);
    assert.equal(settings.querySelector('[data-about-contact]'),null);
    assert.match(dialog.textContent,/dj@swordlab.dev/);
    assert.equal(dialog.querySelector('[data-about-contact]').getAttribute('href'),'mailto:dj@swordlab.dev');
    assert.match(dialog.querySelector('[data-about-feedback]').getAttribute('href'),/^mailto:dj@swordlab.dev\?/);
    for(const link of dialog.querySelectorAll('[data-about-document]')){
      const href=link.getAttribute('href');
      assert.ok(!href.includes('://'));
      await access('src/'+href);
    }
  }
});
test('third-party notices link to every bundled license file',async()=>{
  const {readdir}=await import('node:fs/promises');
  const doc=new JSDOM(await readFile('src/licenses.html','utf8')).window.document;
  const links=[...doc.querySelectorAll('a')].map(a=>a.getAttribute('href'));
  for(const file of await readdir('vendor',{recursive:true})){
    if(/(?:^|\/)(?:PDFJS-LICENSE\.txt|LICENSE(?:_[A-Z0-9_]+)?)$/.test(file)){
      assert.ok(links.includes('../vendor/'+file),file);
    }
  }
});

test('language uses the shared option picker, persists selection and rolls back on error',async()=>{
  const {initLocale}=await import('../src/i18n.mjs');
  const doc=new JSDOM(await readFile('src/library.html','utf8')).window.document;
  let selected=[],onChanged,fail=false;
  const api={i18n:{getUILanguage:()=> 'en-US'},storage:{local:{get:async()=>({uiLanguage:'auto'}),set:async patch=>{
    selected.push(patch.uiLanguage);
    if(fail) throw new Error('storage failed');
    onChanged({uiLanguage:{newValue:patch.uiLanguage}},'local');
  }},onChanged:{addListener:fn=>onChanged=fn}}};
  const language=await initLocale(doc,api,()=>{});
  const dialog=installSettings(doc,language);
  assert.equal(doc.querySelector('#open-about').textContent.trim(),'About');
  assert.equal(doc.querySelector('#open-settings').textContent.trim(),'Settings');
  const mount=dialog.querySelector('#ui-language');
  assert.equal(mount.tagName,'DIV');
  assert.equal(mount.querySelector('select'),null);
  const trigger=mount.querySelector('.category-trigger');
  dialog.open=true;
  // JSDOM does not perform layout; supply the visible modal/trigger bounds.
  dialog.getBoundingClientRect=()=>({top:30,bottom:500,left:30,right:430,width:400,height:470});
  trigger.getBoundingClientRect=()=>({top:180,bottom:210,left:250,right:400,width:150,height:30});
  assert.match(trigger.textContent,/Browser default/);
  trigger.click();
  assert.equal(mount.querySelector('.category-popover').hidden,false);
  assert.equal(mount.querySelectorAll('[role="option"]').length,3);
  assert.match(mount.querySelector('[aria-selected="true"]').textContent,/Browser default/);
  trigger.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  assert.equal(mount.querySelector('.category-popover').hidden,true);
  trigger.click();
  mount.querySelector('[data-option-id="en"]').click();
  await new Promise(r=>setTimeout(r,0));
  assert.deepEqual(selected,['en']);
  assert.match(trigger.textContent,/English/);
  onChanged({uiLanguage:{newValue:'auto'}},'local');
  assert.match(trigger.textContent,/Browser default/);
  fail=true;trigger.click();mount.querySelector('[data-option-id="zh-CN"]').click();
  await new Promise(r=>setTimeout(r,0));
  assert.match(trigger.textContent,/Browser default/);
  assert.match(dialog.querySelector('#language-error').textContent,/Could not change language/);
});

test('Settings shows the authoritative sync mode and links to Orna product management',async()=>{
  const {setLocale}=await import('../src/i18n.mjs');
  setLocale('en');
  const doc=new JSDOM(await readFile('src/library.html','utf8')).window.document;
  let response={ok:true,state:'enabled',mode:'orna_cloud'}, calls=[];
  const dialog=installSettings(doc,undefined,async message=>{
    calls.push(message);
    if(response instanceof Error)throw response;
    return response;
  });
  dialog.showModal=()=>{dialog.open=true;};
  dialog.close=()=>{dialog.open=false;dialog.dispatchEvent(new doc.defaultView.Event('close'));};
  const mode=dialog.querySelector('#settings-cloud-mode');
  const manage=dialog.querySelector('#settings-cloud-manage');
  assert.ok(mode);assert.ok(manage);
  assert.equal(manage.href,'https://swordlab.dev/console/orna/');
  assert.equal(manage.target,'_blank');
  assert.equal(calls.length,0);
  const flush=()=>new Promise(resolve=>setTimeout(resolve,0));
  doc.querySelector('#open-settings').click();
  await flush();
  assert.equal(mode.textContent,'Orna Cloud');
  assert.equal(dialog.querySelector('#settings-cloud-logo').hidden,false);
  assert.deepEqual(calls,[{namespace:'orna-cloud',type:'status'}]);
  const sync=dialog.querySelector('#settings-cloud-sync'),attach=dialog.querySelector('#settings-cloud-attach');
  assert.equal(sync.hidden,false);
  assert.equal(attach.hidden,true);
  sync.click();await flush();
  assert.equal(calls.at(-1).type,'sync');
  response={ok:true,state:'disabled',mode:'off'};
  doc.defaultView.dispatchEvent(new doc.defaultView.Event('focus'));
  await flush();
  assert.equal(mode.textContent,'Off');
  assert.equal(dialog.querySelector('#settings-cloud-logo').hidden,true);
  assert.equal(sync.hidden,true);assert.equal(attach.hidden,true);
  response={ok:true,state:'unsupported',mode:'google_drive'};
  doc.defaultView.dispatchEvent(new doc.defaultView.Event('focus'));
  await flush();
  assert.equal(mode.textContent,'Google Drive');
  assert.equal(dialog.querySelector('#settings-cloud-logo').hidden,true);
  response={ok:true,state:'account-changed',mode:'orna_cloud'};
  doc.defaultView.dispatchEvent(new doc.defaultView.Event('focus'));
  await flush();
  assert.equal(mode.textContent,'Orna Cloud');
  assert.equal(dialog.querySelector('#settings-cloud-logo').hidden,false);
  assert.equal(attach.hidden,false);
  assert.equal(sync.hidden,true);
  response={ok:true,state:'enabled',mode:'orna_cloud'};
  attach.click();await flush();
  assert.equal(calls.at(-1).type,'attach');
  assert.equal(attach.hidden,true);assert.equal(sync.hidden,false);
  response={ok:true,state:'signed-out'};
  doc.defaultView.dispatchEvent(new doc.defaultView.Event('focus'));
  await flush();
  assert.equal(mode.textContent,'Not signed in');
  response=new Error('offline');
  doc.defaultView.dispatchEvent(new doc.defaultView.Event('focus'));
  await flush();
  assert.equal(mode.textContent,'Unavailable');
  dialog.close();
  const before=calls.length;
  doc.defaultView.dispatchEvent(new doc.defaultView.Event('focus'));
  await flush();
  assert.equal(calls.length,before);
  setLocale('zh-CN');
});

test('Cloud Sync keeps mode visible while retrying and reports batch success or failure safely',async()=>{
  const {setLocale}=await import('../src/i18n.mjs');setLocale('en');
  const doc=new JSDOM(await readFile('src/library.html','utf8')).window.document;
  let response={ok:true,state:'enabled',mode:'orna_cloud',lastSyncAt:null,syncState:'never'}, release, calls=[];
  const dialog=installSettings(doc,undefined,async message=>{
    calls.push(message.type);
    if(message.type==='sync')return new Promise(r=>{release=r;});
    return response;
  });
  dialog.showModal=()=>{dialog.open=true;};
  const flush=()=>new Promise(r=>setTimeout(r,0));
  doc.querySelector('#open-settings').click();await flush();
  const mode=dialog.querySelector('#settings-cloud-mode'),status=dialog.querySelector('#settings-cloud-status'),sync=dialog.querySelector('#settings-cloud-sync'),note=dialog.querySelector('#settings-cloud-note');
  assert.equal(mode.textContent,'Orna Cloud');
  assert.equal(dialog.querySelector('#settings-cloud-logo').hidden,false);
  assert.equal(status.textContent,'Not yet synced');
  sync.click();sync.click();
  assert.equal(mode.textContent,'Orna Cloud');
  assert.equal(dialog.querySelector('#settings-cloud-logo').hidden,false);
  assert.equal(status.textContent,'Syncing…');assert.equal(sync.disabled,true);
  assert.deepEqual(calls,['status','sync']);
  release({ok:true,state:'enabled',mode:'orna_cloud',lastSyncAt:100,syncState:'offline'});await flush();
  assert.equal(status.textContent,'Offline');
  assert.equal(sync.disabled,false);assert.equal(sync.hidden,false);
  assert.match(note.textContent,/Check your connection/);
  assert.match(dialog.querySelector('#settings-cloud-last').textContent,/Last successful sync/);
  sync.click();release({ok:true,state:'enabled',mode:'orna_cloud',lastSyncAt:200,syncState:'success'});await flush();
  assert.equal(status.textContent,'Last batch synced');
  assert.equal(note.hidden,true);
  assert.doesNotMatch(dialog.textContent,/Up to date/);
  response={ok:true,state:'enabled',mode:'orna_cloud',lastSyncAt:200,syncState:'error'};
  doc.defaultView.dispatchEvent(new doc.defaultView.Event('focus'));await flush();
  assert.equal(status.textContent,'Sync failed');
  assert.equal(status.dataset.state,'error');
  setLocale('zh-CN');
});

test('Settings uses the canonical purple Orna Cloud mark and hides it for other providers',async()=>{
  const doc=new JSDOM(await readFile('src/library.html','utf8')).window.document;
  const settings=installSettings(doc);
  assert.equal(settings.querySelector('#settings-cloud-logo').getAttribute('src'),'assets/orna-cloud.svg');
  assert.equal(settings.querySelector('#settings-cloud-logo').hidden,true);
  const svg=await readFile('src/assets/orna-cloud.svg','utf8');
  assert.match(svg,/stroke="#8050C4"/);
  assert.match(svg,/M17\.5 19H9a7 7 0 1 1 6\.71-9h1\.79a4\.5 4\.5 0 1 1 0 9Z/);
});
