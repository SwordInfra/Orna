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
    assert.equal(doc.querySelector('header #open-about'),null);
    assert.equal(doc.querySelector('#open-settings').textContent.trim(),'设置');
    assert.ok(doc.querySelector('#open-settings').closest('header'));
    assert.equal(doc.querySelectorAll('.top-tab').length,2);
    const settings=installSettings(doc);
    const entry=settings.querySelector('#open-about');
    assert.equal(entry.querySelector('span').textContent,'关于');
    const dialog=installAbout(doc,{version:'9.8.7'});
    assert.equal(doc.querySelector('[data-about-version]'),null);
    assert.equal(dialog.querySelector('.about-brand .about-version'),null);
    assert.equal(dialog.querySelector('[data-current-version]').textContent,'9.8.7');
    assert.equal(dialog.querySelector('.about-brand').nextElementSibling.className,'about-version-card');
    assert.equal(dialog.querySelector('.about-details'),null);
    assert.equal(dialog.querySelectorAll('[data-current-version]').length,1);
    assert.equal(dialog.querySelector('[data-check]'),null);
    assert.match(dialog.textContent,/SwordLab/);
    assert.equal(dialog.querySelector('[data-cover-authorization]'),null);
    assert.equal(dialog.querySelector('#ui-language'),null);
    assert.equal(installSettings(doc),settings);
    assert.ok(settings.querySelector('#ui-language'));
    assert.equal(settings.querySelector('[data-cover-authorization]').textContent,'去设置');
    assert.equal(settings.querySelector('[data-about-contact]'),null);
    assert.match(dialog.textContent,/dj@swordlab.dev/);
    assert.equal(dialog.querySelector('[data-about-contact]').getAttribute('href'),'mailto:dj@swordlab.dev');
    assert.match(dialog.querySelector('[data-about-feedback]').getAttribute('href'),/^mailto:dj@swordlab.dev\?/);
    const guide=dialog.querySelector('[data-about-guide]');
    assert.equal(guide.getAttribute('href'),'library.html#onboarding');
    assert.equal(guide.querySelector('span').textContent,'使用引导');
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
  assert.equal(dialog.querySelector('#open-about span').textContent.trim(),'About');
  assert.equal(doc.querySelector('#open-settings').textContent.trim(),'Settings');
  const mount=dialog.querySelector('#ui-language');
  assert.equal(mount.tagName,'DIV');
  assert.equal(mount.querySelector('select'),null);
  const trigger=mount.querySelector('.category-trigger');
  dialog.open=true;
  // JSDOM does not perform layout; supply the visible modal/trigger bounds.
  dialog.getBoundingClientRect=()=>({top:30,bottom:500,left:30,right:430,width:400,height:470});
  trigger.getBoundingClientRect=()=>({top:180,bottom:210,left:250,right:400,width:150,height:30});
  assert.match(trigger.textContent,/English/);
  trigger.click();
  assert.equal(mount.querySelector('.category-popover').hidden,false);
  assert.equal(mount.querySelectorAll('[role="option"]').length,5);
  assert.equal(mount.querySelector('[data-option-id="zh-TW"]').textContent.trim(),'繁體中文');
  assert.equal(mount.querySelector('[data-option-id="ja"]').textContent.trim(),'日本語');
  assert.match(mount.querySelector('[aria-selected="true"]').textContent,/Browser default/);
  trigger.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
  assert.equal(mount.querySelector('.category-popover').hidden,true);
  trigger.click();
  mount.querySelector('[data-option-id="en"]').click();
  await new Promise(r=>setTimeout(r,0));
  assert.deepEqual(selected,['en']);
  assert.match(trigger.textContent,/English/);
  onChanged({uiLanguage:{newValue:'auto'}},'local');
  assert.match(trigger.textContent,/English/);
  fail=true;trigger.click();mount.querySelector('[data-option-id="zh-CN"]').click();
  await new Promise(r=>setTimeout(r,0));
  assert.match(trigger.textContent,/English/);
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
  assert.equal(sync.hidden,true);assert.equal(attach.hidden,true);
  response={ok:true,state:'unsupported',mode:'google_drive'};
  doc.defaultView.dispatchEvent(new doc.defaultView.Event('focus'));
  await flush();
  assert.equal(mode.textContent,'Google Drive');
  response={ok:true,state:'account-changed',mode:'orna_cloud'};
  doc.defaultView.dispatchEvent(new doc.defaultView.Event('focus'));
  await flush();
  assert.equal(mode.textContent,'Orna Cloud');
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
  assert.equal(status.textContent,'Not yet synced');
  sync.click();sync.click();
  assert.equal(mode.textContent,'Orna Cloud');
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

test('library settings mount inline without backup management in either UI',async()=>{
  const full=new JSDOM(await readFile('src/library.html','utf8')).window.document;
  const dialog=installSettings(full,undefined,async()=>({ok:true,state:'disabled',mode:'off'}),{inline:true});
  assert.equal(dialog.parentElement.id,'settings-mount');
  assert.equal(dialog.querySelector('.about-close').hidden,true);
  assert.ok(dialog.classList.contains('settings-page'));
  dialog.show=()=>{dialog.open=true;};
  full.querySelector('#open-settings').click();
  assert.equal(dialog.open,true);
  const popup=new JSDOM(await readFile('src/popup.html','utf8')).window.document;
  const compact=installSettings(popup);
  assert.equal(compact.querySelector('.settings-backup-link'),null);
  assert.equal(full.querySelector('#settings-backup'),null);
});

test('appearance picker has three choices, updates from shared storage and rolls back on error',async()=>{
  const doc=new JSDOM(await readFile('src/popup.html','utf8')).window.document;
  let current='system', subscriber, fail=false;
  const theme={get preference(){return current;},subscribe(fn){subscriber=fn;},async select(v){
    if(fail)throw Error('storage failure');
    current=v;subscriber(v);
  }};
  const dialog=installSettings(doc,undefined,async()=>({ok:true,state:'disabled',mode:'off'}),{theme});
  const mount=dialog.querySelector('#ui-theme');
  const trigger=mount.querySelector('.category-trigger');
  assert.match(trigger.textContent,/跟随系统/);
  assert.deepEqual([...mount.querySelectorAll('[role="option"]')].map(x=>x.dataset.optionId),['system','light','dark']);
  dialog.open=true;
  dialog.getBoundingClientRect=()=>({top:0,bottom:500,left:0,right:400,width:400,height:500});
  trigger.getBoundingClientRect=()=>({top:100,bottom:130,left:200,right:350,width:150,height:30});
  trigger.click();
  mount.querySelector('[data-option-id="dark"]').click();
  await new Promise(r=>setTimeout(r,0));
  assert.equal(current,'dark');
  assert.match(trigger.textContent,/深色/);
  current='light';subscriber('light');
  assert.match(trigger.textContent,/浅色/);
  fail=true;
  trigger.click();mount.querySelector('[data-option-id="system"]').click();
  await new Promise(r=>setTimeout(r,0));
  assert.match(trigger.textContent,/浅色/);
  assert.equal(dialog.querySelector('#theme-error').hidden,false);
});

test('Cloud Sync has an explicit Console entry for server-managed preferences in both settings layouts',async()=>{
  const {setLocale}=await import('../src/i18n.mjs');
  try {
    for(const locale of ['zh-CN','en']){
      setLocale(locale);
      for(const inline of [false,true]){
        const doc=new JSDOM(await readFile(inline?'src/library.html':'src/popup.html','utf8')).window.document;
        const dialog=installSettings(doc,undefined,async()=>({ok:true,state:'signed-out'}),{inline});
        const link=dialog.querySelector('#settings-cloud-manage');
        assert.equal(link.textContent.trim(),locale==='en'?'Open Console ↗':'前往 Console ↗');
        assert.equal(link.href,'https://swordlab.dev/console/orna/');
        assert.equal(link.target,'_blank');
        assert.match(link.rel,/noopener/);
        assert.equal(link.hidden,false);
        const hint=dialog.querySelector('#settings-cloud-console-note');
        assert.match(hint.textContent,/Console/);
        assert.match(hint.textContent,locale==='en'?/PDF storage/:/PDF 云端存储/);
        assert.ok(link.closest('#settings-cloud').contains(hint));
      }
    }
  } finally {setLocale('zh-CN');}
});


test('both permission rows share layout and report live authorization status in both settings views',async()=>{
  for(const inline of [false,true]){
    const doc=new JSDOM(await readFile(inline?'src/library.html':'src/popup.html','utf8')).window.document;
    let file=true, web=false, opened;
    const listeners=[];
    doc.defaultView.chrome={runtime:{id:'a'.repeat(32)},extension:{isAllowedFileSchemeAccess:async()=>file},
      tabs:{create:async details=>{opened=details.url;}},permissions:{contains:async()=>web,onAdded:{addListener:fn=>listeners.push(fn)},onRemoved:{addListener:fn=>listeners.push(fn)}}};
    const dialog=installSettings(doc,undefined,async()=>({ok:true}),{inline});
    const rows=[...dialog.querySelectorAll('.settings-permission-row')];
    assert.equal(rows.length,2);
    const buttons=rows.map(row=>row.querySelector('button'));
    assert.deepEqual(buttons.map(b=>b.className),['outline','outline']);
    assert.deepEqual(buttons.map(b=>b.textContent),['去设置','去设置']);
    const status=rows.map(row=>row.querySelector('[role="status"]'));
    await new Promise(r=>setTimeout(r,0));
    assert.deepEqual(status.map(s=>s.textContent),['✓ 已授权','未授权']);
    assert.equal(buttons[0].disabled,false);
    buttons[0].click();await new Promise(r=>setTimeout(r,0));assert.match(opened,/extensions\/\?id=/);
    file=false;web=true;
    doc.defaultView.dispatchEvent(new doc.defaultView.Event('focus'));
    await new Promise(r=>setTimeout(r,0));
    assert.deepEqual(status.map(s=>s.textContent),['未授权','✓ 已授权']);
    web=false;listeners.at(-1)();await new Promise(r=>setTimeout(r,0));
    assert.equal(status[1].textContent,'未授权');
  }
});


test('Cloud Sync groups mode and synchronization details into distinct rows',async()=>{
  const doc=new JSDOM(await readFile('src/library.html','utf8')).window.document;
  const dialog=installSettings(doc,undefined,async()=>({ok:true}),{inline:true});
  const mode=dialog.querySelector('#settings-cloud-mode').closest('.settings-cloud-row');
  const sync=dialog.querySelector('#settings-cloud-status').closest('.settings-cloud-row');
  assert.notEqual(mode,sync);
  assert.equal(mode.querySelector('strong').textContent,'同步模式');
  assert.equal(sync.querySelector('strong').textContent,'同步状态');
  assert.ok(sync.contains(dialog.querySelector('#settings-cloud-last')));
  for(const id of ['sync','retry','attach','consent'])assert.ok(sync.contains(dialog.querySelector('#settings-cloud-'+id)));
});
