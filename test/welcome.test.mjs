import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {openWelcomeOnInstall, installWelcome, extensionSettingsUrl} from '../src/welcome.mjs';
import {setLocale,localizeStatic} from '../src/i18n.mjs';

test('welcome opens once on fresh install; updates, repeated install events and old users never reopen it',async()=>{
  const opened=[]; const data={};
  const api={runtime:{getURL:path=>'chrome-extension://test/'+path},tabs:{create:async args=>opened.push(args)},storage:{local:{get:async()=>({...data}),set:async patch=>Object.assign(data,patch)}}};
  assert.equal(await openWelcomeOnInstall({reason:'install'},api),true);
  assert.equal(await openWelcomeOnInstall({reason:'install'},api),false);
  for(const reason of ['update','chrome_update','shared_module_update']) assert.equal(await openWelcomeOnInstall({reason},api),false);
  assert.deepEqual(opened,[{url:'chrome-extension://test/src/welcome.html'}]);
  delete data.welcomeIntroduced;
  data.coverAuthorizationIntroSeen=true;
  assert.equal(await openWelcomeOnInstall({reason:'install'},api),false);
  delete data.welcomeIntroduced; delete data.coverAuthorizationIntroSeen;
  data.books=[{id:'existing',tracked:true}];
  assert.equal(await openWelcomeOnInstall({reason:'install'},api),false);
  assert.equal(data.books.length,1);
  delete data.welcomeIntroduced; delete data.books;
  assert.equal(await openWelcomeOnInstall({reason:'update'},api),false);
  assert.equal(await openWelcomeOnInstall({reason:'install'},api),false);
  assert.equal(opened.length,1);
});
test('welcome has localized optional actions; requests only after explicit click and refreshes real permission state',async()=>{
  const doc=new JSDOM(await readFile('src/welcome.html','utf8'),{url:'chrome-extension://test/src/welcome.html'}).window.document;
  let web=false,file=false,grant=false;
  const requests=[],tabs=[];
  const api={runtime:{id:'test'},permissions:{contains:async()=>web,request:async details=>{requests.push(details);web=grant;return grant;}},extension:{isAllowedFileSchemeAccess:async()=>file},tabs:{create:async details=>tabs.push(details)}};
  setLocale('en');
  localizeStatic(doc);
  try{
    const controller=installWelcome(doc,api);
    await controller.refresh();
    const access=doc.querySelector('#welcome-access');
    const files=doc.querySelector('#welcome-files');
    assert.equal(doc.querySelector('h1').textContent,'Welcome to WebLibrary');
    assert.equal(requests.length,0);
    assert.equal(access.disabled,false);
    access.click();await new Promise(r=>setTimeout(r,0));
    assert.deepEqual(requests,[{origins:['http://*/*','https://*/*']}]);
    assert.match(doc.querySelector('#welcome-access-status').textContent,/not granted/i);
    assert.equal(access.disabled,false);
    grant=true;access.click();await new Promise(r=>setTimeout(r,0));
    assert.equal(access.disabled,true);
    assert.match(access.textContent,/Granted/);
    files.click();await new Promise(r=>setTimeout(r,0));
    assert.deepEqual(tabs,[{url:'chrome://extensions/?id=test'}]);
    file=true;await controller.refresh();
    assert.equal(files.disabled,false);
    assert.equal(doc.querySelector('#welcome-files-status').textContent,'Enabled');
    assert.equal(doc.querySelector('#welcome-start').getAttribute('href'),'library.html');
    assert.equal(extensionSettingsUrl('test','Mozilla Edg/150.0'),'edge://extensions/?id=test');
  }finally{setLocale('zh-CN');}
});
test('no automatic authorization prompt in normal record interfaces',async()=>{
  for(const file of ['src/popup.js','src/library.js'])assert.doesNotMatch(await readFile(file,'utf8'),/offerOnce|claim-cover-intro|permissions\.request/);
});
