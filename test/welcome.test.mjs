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

test('Chrome and Edge explain the same PDF behavior and request only web origins',async()=>{
  const html=await readFile('src/welcome.html','utf8');
  const origins=['http://*/*','https://*/*'];
  for(const ua of ['Mozilla Chrome/158.0','Mozilla Chrome/158.0 Edg/158.0']){
    const doc=new JSDOM(html).window.document;
    Object.defineProperty(doc.defaultView.navigator,'userAgent',{value:ua});
    const requests=[];let granted=false;
    const api={runtime:{id:'test'},permissions:{contains:async details=>{assert.deepEqual(details,{origins});return granted;},request:async details=>{requests.push(details);granted=true;return true;}},extension:{isAllowedFileSchemeAccess:async()=>false},tabs:{create:async()=>{}}};
    const controller=installWelcome(doc,api);await controller.refresh();
    assert.match(doc.body.textContent,/Orna Reader/);
    assert.match(doc.body.textContent,/不会自动收藏/);
    assert.doesNotMatch(doc.body.textContent,/截图|Chrome|Edge/);
    assert.match(doc.querySelector('#welcome-access-description').textContent,/HTTP\/HTTPS/);
    assert.equal(requests.length,0);
    doc.querySelector('#welcome-access').click();await new Promise(r=>setTimeout(r,0));
    assert.deepEqual(requests,[{origins}]);
    assert.equal(doc.querySelector('#welcome-access').disabled,true);
  }
});

test('first install requires every applicable permission before completing setup',async()=>{
  const html=await readFile('src/welcome.html','utf8');
  for(const ua of ['Mozilla Chrome/158.0','Mozilla Chrome/158.0 Edg/158.0']){
    const doc=new JSDOM(html).window.document;
    Object.defineProperty(doc.defaultView.navigator,'userAgent',{value:ua});
    const data={welcomeAuthorizationPending:true};let web=false,file=false,navigated=0;
    const api={runtime:{id:'test'},storage:{local:fixtureStorage(data)},permissions:{contains:async()=>web},extension:{isAllowedFileSchemeAccess:async()=>file}};
    const controller=installWelcome(doc,api,{navigate:()=>navigated++});
    const start=doc.querySelector('#welcome-start');
    await controller.refresh();assert.equal(start.disabled,true);
    web=true;file=true;await controller.refresh();
    assert.equal(start.disabled,false);

    file=false;start.click();await new Promise(r=>setTimeout(r,0));
    assert.equal(navigated,0);assert.equal(data.welcomeAuthorizationPending,true);
    assert.equal(data.onboardingPending,undefined);
    file=true;await controller.refresh();start.click();await new Promise(r=>setTimeout(r,0));
    assert.equal(navigated,1);assert.equal(data.welcomeAuthorizationPending,false);
    assert.equal(data.onboardingPending,true);
    delete data.onboardingPending;
    await controller.refresh();start.click();await new Promise(r=>setTimeout(r,0));
    assert.equal(data.onboardingPending,undefined,'revisiting permissions does not rearm the guide');
  }
});

test('first-run commercial offer is only shown after permission onboarding and positive server discovery',async()=>{
 const html=await readFile('src/welcome.html','utf8');
 for(const enabled of [true,false]){
  const doc=new JSDOM(html).window.document;
  const data={welcomeAuthorizationPending:true};let navigated;
  const api={runtime:{id:'test'},storage:{local:fixtureStorage(data)},permissions:{contains:async()=>true},extension:{isAllowedFileSchemeAccess:async()=>true}};
  const c=installWelcome(doc,api,{navigate:()=>navigated='records',offerTrial:async()=>enabled,navigateTrial:()=>navigated='trial'});
  await c.refresh();doc.querySelector('#welcome-start').click();
  await new Promise(r=>setTimeout(r,0));
  assert.equal(navigated,enabled?'trial':'records');
  assert.equal(data.onboardingPending,true,'already granted permissions still lead to the guide');
  assert.equal(data.welcomeAuthorizationPending,false);
 }
});
