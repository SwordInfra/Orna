import {fixtureStorage} from './record-storage-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {openWelcomeOnInstall, installWelcome, extensionSettingsUrl} from '../src/welcome.mjs';
import {setLocale,localizeStatic} from '../src/i18n.mjs';

test('welcome opens once on fresh install; updates, repeated install events and old users never reopen it',async()=>{
  const opened=[]; const data={};
  const api={runtime:{getURL:path=>'chrome-extension://test/'+path},tabs:{create:async args=>opened.push(args)},storage:{local:fixtureStorage(data)}};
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
    assert.equal(doc.querySelector('h1').textContent,'Welcome to Orna');
    assert.equal(files.closest('.welcome-row').querySelector('h2').textContent,'Local file access');
    assert.match(files.closest('.welcome-row').querySelector('.welcome-copy p').textContent,/read the contents of saved local PDFs/);
    assert.match(access.closest('.welcome-row').querySelector('.welcome-copy p').textContent,/all HTTP\/HTTPS websites/);
    for (const button of [access,files]) assert.doesNotMatch(button.closest('.welcome-row').querySelector('.welcome-copy p').textContent,/cover/i);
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
    assert.equal(files.disabled,true);
    assert.equal(files.textContent,access.textContent);
    assert.equal(files.textContent,'Granted');
    assert.equal(files.dataset.granted,'true');
    assert.equal(doc.querySelector('#welcome-files-status').hidden,true);
    assert.equal(doc.querySelector('#welcome-files-status').textContent,'');
    files.click();await new Promise(r=>setTimeout(r,0));
    assert.equal(tabs.length,1);
    file=false;await controller.refresh();
    assert.equal(files.disabled,false);
    assert.equal(files.textContent,'Settings');
    assert.equal(files.dataset.granted,'false');
    assert.equal(doc.querySelector('#welcome-start').disabled,true);
    assert.equal(extensionSettingsUrl('test','Mozilla Edg/150.0'),'edge://extensions/?id=test');
  }finally{setLocale('zh-CN');}
});
test('no automatic authorization prompt in normal record interfaces',async()=>{
  for(const file of ['src/popup.js','src/library.js'])assert.doesNotMatch(await readFile(file,'utf8'),/offerOnce|claim-cover-intro|permissions\.request/);
});

test('Chrome alone offers optional page tracking permission, and only after explicit click',async()=>{
  const html=await readFile('src/welcome.html','utf8');
  for(const [ua,expected] of [['Mozilla Chrome/158.0',true],['Mozilla Chrome/158.0 Edg/158.0',false]]){
    const doc=new JSDOM(html).window.document;
    Object.defineProperty(doc.defaultView.navigator,'userAgent',{value:ua});
    const requests=[];let granted=false;
    const api={runtime:{id:'test'},permissions:{contains:async details=>details.permissions?granted:false,request:async details=>{requests.push(details);granted=true;return true;}},extension:{isAllowedFileSchemeAccess:async()=>false},tabs:{create:async()=>{}}};
    const controller=installWelcome(doc,api);await controller.refresh();
    const row=doc.querySelector('#welcome-visual-row'),button=doc.querySelector('#welcome-visual');
    assert.equal(row.hidden,!expected);
    assert.equal(requests.length,0);
    if(expected){
      button.click();await new Promise(r=>setTimeout(r,0));
      assert.deepEqual(requests,[{permissions:['activeTab']}]);
      assert.equal(button.disabled,true);
    }else{
      button.click();await new Promise(r=>setTimeout(r,0));
      assert.equal(requests.length,0);
    }
  }
});

test('first install requires every applicable permission before completing setup',async()=>{
  const html=await readFile('src/welcome.html','utf8');
  for(const ua of ['Mozilla Chrome/158.0','Mozilla Chrome/158.0 Edg/158.0']){
    const doc=new JSDOM(html).window.document;
    Object.defineProperty(doc.defaultView.navigator,'userAgent',{value:ua});
    const data={welcomeAuthorizationPending:true};let web=false,file=false,visual=false,navigated=0;
    const api={runtime:{id:'test'},storage:{local:fixtureStorage(data)},permissions:{contains:async p=>p.permissions?visual:web},extension:{isAllowedFileSchemeAccess:async()=>file}};
    const controller=installWelcome(doc,api,{navigate:()=>navigated++});
    const start=doc.querySelector('#welcome-start');
    await controller.refresh();assert.equal(start.disabled,true);
    web=true;file=true;await controller.refresh();
    assert.equal(start.disabled,!ua.includes('Edg/'));
    visual=true;await controller.refresh();assert.equal(start.disabled,false);
    file=false;start.click();await new Promise(r=>setTimeout(r,0));
    assert.equal(navigated,0);assert.equal(data.welcomeAuthorizationPending,true);
    file=true;await controller.refresh();start.click();await new Promise(r=>setTimeout(r,0));
    assert.equal(navigated,1);assert.equal(data.welcomeAuthorizationPending,false);
  }
});

test('Safari onboarding does not require unavailable Chromium file or visual permissions',async()=>{
  const doc=new JSDOM(await readFile('src/welcome.html','utf8')).window.document;
  Object.defineProperty(doc.defaultView.navigator,'userAgent',{value:'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.3.1 Safari/605.1.15'});
  const data={welcomeAuthorizationPending:true};let web=false,navigated=0;
  const api={runtime:{id:'safari'},storage:{local:fixtureStorage(data)},permissions:{contains:async()=>web}};
  const controller=installWelcome(doc,api,{navigate:()=>navigated++});
  const start=doc.querySelector('#welcome-start');
  await controller.refresh();
  assert.equal(start.disabled,true);
  assert.equal(doc.querySelector('#welcome-files').closest('.welcome-row').hidden,true);
  assert.equal(doc.querySelector('#welcome-visual-row').hidden,true);
  web=true;await controller.refresh();assert.equal(start.disabled,false);
  start.click();await new Promise(r=>setTimeout(r,0));
  assert.equal(navigated,1);assert.equal(data.welcomeAuthorizationPending,false);
});
