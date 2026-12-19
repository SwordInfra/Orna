import test,{afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {installAbout,installSettings} from '../src/about.mjs';
import {installCrxUpdateUI,showUpdateSuccess} from '../src/crx-update-ui.mjs';
import {registerNativeUpdate,UPDATE_SUCCESS_KEY} from '../src/crx-update-controller.mjs';
const id='a'.repeat(32),manifest={version:'0.0.59',update_url:'https://assets.swordlab.dev/orna/crx/update.xml'};
const windows=[];
afterEach(()=>{for(const win of windows.splice(0))win.close();});
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
function fixture({stored,installed=manifest,granted=false}={}){
 const listeners=[],changes=[],messages=[],calls=[],permissions=[];
 let fail=false,reply,version=installed.version,networkError=false,denied=false,notes=[];
 const runtime={id,getManifest:()=>installed,onUpdateAvailable:{addListener:fn=>listeners.push(fn)},onMessage:{addListener:fn=>messages.push(fn)},
   requestUpdateCheck:fn=>{calls.push('check');reply=fn;},
   reload:()=>{calls.push('reload');if(fail)throw Error('reload');},
   sendMessage:msg=>new Promise(resolve=>{for(const listener of messages)if(listener(msg,{id,url:'chrome-extension://'+id+'/src/library.html'},resolve))return;resolve(null);})};
 const api={runtime,permissions:{contains:async()=>granted,request:async value=>{permissions.push(value);return denied?false:(granted=true);}},storage:{local:{get:async()=>({}),set:async()=>{},remove:async()=>{}},session:{get:async()=>stored??{},remove:async key=>{if(stored)delete stored[key];},set:async patch=>{
   const old=stored??{};stored={...old,...patch};changes.forEach(fn=>fn(Object.fromEntries(Object.entries(patch).map(([k,v])=>[k,{oldValue:old[k],newValue:v}])),'session'));
 }},onChanged:{addListener:fn=>changes.push(fn)}}};
 const controller=registerNativeUpdate(api,{fetcher:async()=>{if(networkError)throw Error('network');return new Response(JSON.stringify({id,version,notes,url:'https://assets.swordlab.dev/orna/crx/releases/'+'b'.repeat(64)+'/Orna-'+version+'.crx'}));}});
 return {api,calls,permissions,controller,setRelease:v=>version=v,setNotes:n=>notes=n,networkError:()=>networkError=true,deny:()=>denied=true,
   emit:async version=>{listeners.forEach(fn=>fn({version}));await controller.snapshot();},
   reply:async(status,version,error)=>{runtime.lastError=error?{message:error}:undefined;reply(status,version?{version}:undefined);runtime.lastError=undefined;await controller.snapshot();},
   failReload:()=>{fail=true;},get stored(){return stored;}};
}
async function page(path,api,inline=false,options={}){
 const win=new JSDOM(await readFile(path,'utf8')).window;windows.push(win);
 const doc=win.document;
 const settings=installSettings(doc,undefined,async()=>({ok:true}),{inline,manifest:api.runtime.getManifest()});
 const about=installAbout(doc,api.runtime.getManifest());
 const ui=installCrxUpdateUI(doc,api,options);
 await tick();
 return {doc,settings,about,ui};
}
const check=ui=>ui.card.querySelector('[data-check]');
const install=ui=>ui.card.querySelector('[data-install]');
const status=ui=>ui.card.dataset.state;
test('CRX has a visible independent update section in both settings interfaces, not a nested About action',async()=>{
 for(const [path,inline] of [['src/library.html',true],['src/popup.html',false]]){
  const x=fixture(),{doc,settings,about,ui}=await page(path,x.api,inline);
  assert.equal(settings.querySelector('#settings-about').previousElementSibling.id,'settings-update');
  assert.ok(ui.card.querySelector('[data-check]'));
  assert.equal(ui.card.querySelector('[data-current-version]').textContent,manifest.version);
  assert.equal(about.querySelector('[data-check]'),null);
  assert.match(about.textContent,/0\.0\.59/);
  if(inline)assert.equal(doc.querySelector('[data-settings-section="about"]').previousElementSibling.getAttribute('aria-controls'),'settings-update');
  assert.equal(ui.banner.hidden,true);
  assert.equal(ui.banner.querySelector('[data-install]'),null);
  assert.deepEqual(x.calls,[]); // Never automatically call the throttled on-demand API.
 }
});

test('update notification and settings navigation reuse the same symmetric vector icon',async()=>{
 const x=fixture({granted:true});x.setRelease('0.0.60');
 const full=await page('src/library.html',x.api,true),popup=await page('src/popup.html',x.api);
 const icons=[full.ui.banner.querySelector('svg'),popup.ui.banner.querySelector('svg'),full.doc.querySelector('[data-settings-section="update"] svg')];
 const paths=icon=>[...icon.querySelectorAll('path')].map(path=>path.getAttribute('d'));
 for(const icon of icons){
  assert.ok(icon.classList.contains('crx-update-icon'));
  assert.equal(icon.getAttribute('viewBox'),'0 0 24 24');
  assert.equal(icon.getAttribute('aria-hidden'),'true');
  assert.deepEqual(paths(icon),['M4 12a8 8 0 0 1 13.66-5.66L20 9','M20 4v5h-5','M20 12a8 8 0 0 1-13.66 5.66L4 15','M4 20v-5h5']);
 }
 assert.equal(full.ui.banner.hidden,false);assert.equal(popup.ui.banner.hidden,false);
});

test('manual discovery checks server without calling native API; only update button starts native download',async()=>{
 const x=fixture(),{ui}=await page('src/popup.html',x.api);
 check(ui).click();assert.equal(status(ui),'checking');await tick();
 assert.equal(status(ui),'current');assert.deepEqual(x.calls,[]);
 x.setRelease('0.0.60');check(ui).click();await tick();
 assert.equal(status(ui),'available');assert.equal(ui.card.querySelector('[data-target-version]').textContent,'0.0.60');
 assert.deepEqual(x.calls,[]);assert.equal(ui.banner.hidden,false);
 install(ui).click();await tick();assert.equal(status(ui),'installing');assert.deepEqual(x.calls,['check']);
 await x.reply('update_available','0.0.60');assert.equal(status(ui),'installing');assert.deepEqual(x.calls,['check']);
 await x.emit('0.0.60');assert.equal(status(ui),'restarting');assert.deepEqual(x.calls,['check','reload']);
});
test('throttling preserves server version and keeps update action; no retry loop',async()=>{
 const x=fixture(),{ui}=await page('src/popup.html',x.api);
 x.setRelease('0.0.60');check(ui).click();await tick();install(ui).click();await tick();
 await x.reply('throttled');assert.equal(status(ui),'throttled');assert.equal(install(ui).hidden,false);
 assert.equal(ui.card.querySelector('[data-target-version]').textContent,'0.0.60');assert.deepEqual(x.calls,['check']);
});
test('ready notification skips native check, passive event does not reload',async()=>{
 const x=fixture(),{ui}=await page('src/library.html',x.api,true);
 await x.emit('0.0.58');assert.ok(ui.banner.hidden);
 await x.emit('0.0.60');assert.equal(status(ui),'ready');assert.deepEqual(x.calls,[]);
 x.failReload();install(ui).click();await tick();assert.equal(status(ui),'install-error');
 assert.equal(install(ui).hidden,false);assert.deepEqual(x.calls,['reload']);
});
test('automatically discovers with existing grant without asking permission',async()=>{
 const x=fixture({granted:true});x.setRelease('0.0.60');const {ui}=await page('src/popup.html',x.api);
 assert.equal(status(ui),'available');assert.deepEqual(x.permissions,[]);assert.deepEqual(x.calls,[]);
});
test('optional permission denial and failed network do not trigger native check or claim current',async()=>{
 const x=fixture(),{ui}=await page('src/popup.html',x.api);x.deny();
 check(ui).click();await tick();assert.equal(status(ui),'permission-error');assert.deepEqual(x.calls,[]);
 const y=fixture(),other=await page('src/popup.html',y.api);y.networkError();
 check(other.ui).click();await tick();assert.equal(status(other.ui),'check-error');assert.deepEqual(y.calls,[]);
});
test('multiple views share discovered/ready state and dismissals',async()=>{
 const x=fixture(),first=await page('src/popup.html',x.api);
 const second=await page('src/library.html',x.api,true);
 await x.emit('0.0.60');assert.equal(status(first.ui),'ready');assert.equal(status(second.ui),'ready');
 first.ui.banner.querySelector('[data-dismiss]').click();await tick();
 assert.ok(first.ui.banner.hidden&&second.ui.banner.hidden);
 assert.equal(second.doc.querySelector('[data-update-badge]').hidden,false);
 await x.emit('0.0.61');assert.equal(second.ui.banner.hidden,false);
 install(second.ui).click();await tick();assert.deepEqual(x.calls,['reload']);
});
test('session ready state survives view reopen; installed version clears stale state',async()=>{
 const x=fixture(),first=await page('src/popup.html',x.api);
 await x.emit('0.0.60');first.ui.banner.querySelector('[data-dismiss]').click();await tick();
 const y=fixture({stored:x.stored}),second=await page('src/library.html',y.api,true);
 assert.equal(status(second.ui),'ready');assert.equal(second.ui.banner.hidden,true);assert.equal(install(second.ui).hidden,false);
 const z=fixture({stored:x.stored,installed:{...manifest,version:'0.0.60'}}),updated=await page('src/library.html',z.api,true);
 assert.ok(updated.ui.banner.hidden);assert.ok(updated.doc.querySelector('[data-update-badge]').hidden);
});
test('unpacked builds retain the informational About card',async()=>{
 const x=fixture();x.api.runtime.getManifest=()=>({version:'0.0.59'});
 const {ui,settings,about}=await page('src/library.html',x.api,true);
 assert.equal(ui,null);assert.equal(settings.querySelector('#settings-update'),null);
 assert.ok(about.querySelector('.about-version-card'));
});

test('full library scroll spy sees the CRX section and About remains last',async()=>{
 const {installSettingsNavigation}=await import('../src/settings-navigation.mjs');
 const x=fixture();
 let navigateUpdate;
 const {doc,settings,ui}=await page('src/library.html',x.api,true,{onOpenUpdate:()=>navigateUpdate()});
 const ids=['general','appearance','permissions','cloud','update','about'];
 assert.deepEqual([...doc.querySelectorAll('#settings-nav [data-settings-section]')].map(b=>b.dataset.settingsSection),ids);
 assert.deepEqual([...settings.querySelectorAll(':scope > .settings-card')].map(s=>s.id),ids.map(id=>'settings-'+id));
 const scroll=doc.querySelector('#view-settings');
 scroll.hidden=false;
 doc.defaultView.matchMedia=()=>({matches:true});
 Object.defineProperties(scroll,{scrollHeight:{value:1300},clientHeight:{value:400}});
 scroll.getBoundingClientRect=()=>({top:0});
 [...settings.querySelectorAll(':scope > .settings-card')].forEach((section,i)=>{
  section.getBoundingClientRect=()=>({top:24+i*150-scroll.scrollTop});
 });
 scroll.scrollTo=({top})=>{scroll.scrollTop=top;scroll.dispatchEvent(new doc.defaultView.Event('scrollend'));};
 const nav=installSettingsNavigation(doc);
 nav.reset();
 const {openSettingsRoute}=await import('../src/settings-navigation.mjs');
 let opened=0;navigateUpdate=()=>openSettingsRoute('#settings-update',()=>{opened++;nav.reset();},nav);
 await x.emit('0.0.60');
 ui.banner.querySelector('[data-open-update]').click();
 assert.equal(opened,1);
 assert.equal(scroll.scrollTop,600);
 assert.equal(doc.querySelector('#settings-nav [aria-current="location"]').dataset.settingsSection,'update');
});


test('success route requires a real completion receipt and consumes it once',async()=>{
 const x=fixture({stored:{[UPDATE_SUCCESS_KEY]:{version:manifest.version}}}),{doc}=await page('src/library.html',x.api,true);
 const messages=[];
 await showUpdateSuccess(x.api,(message,duration)=>messages.push({message,duration}));
 assert.equal(messages.length,1);assert.match(messages[0].message,/0\.0\.59/);assert.ok(messages[0].duration>=4000);
 await showUpdateSuccess(x.api,()=>assert.fail('already consumed'));
 const y=fixture({stored:{[UPDATE_SUCCESS_KEY]:{version:'0.0.58'}}});
 await showUpdateSuccess(y.api,()=>assert.fail('wrong installed version'));
 const {openSettingsRoute}=await import('../src/settings-navigation.mjs');
 const routes=[];assert.equal(openSettingsRoute('#settings-update-success',()=>routes.push('settings'),{open:s=>routes.push(s)}),true);
 assert.deepEqual(routes,['settings','update']);
});


test('notification opens the update section in the current library, not the install action',async()=>{
 const x=fixture();
 let opened=0;
 const {doc,ui}=await page('src/library.html',x.api,true,{onOpenUpdate:()=>{opened++;}});
 await x.emit('0.0.60');
 const action=ui.banner.querySelector('button[data-open-update]');
 assert.ok(action,'notification must be a keyboard-accessible button');
 assert.equal(action.type,'button');
 assert.match(action.textContent,/0\.0\.60/);
 action.querySelector('svg').dispatchEvent(new doc.defaultView.MouseEvent('click',{bubbles:true}));
 action.querySelector('span').click();
 assert.equal(opened,2);
 assert.deepEqual(x.calls,[]);
 assert.equal(ui.banner.hidden,false);
 ui.banner.querySelector('[data-dismiss]').click();await tick();
 assert.equal(opened,2);assert.equal(ui.banner.hidden,true);
});
test('popup notification opens its existing settings dialog and scrolls to Software Update',async()=>{
 const x=fixture();
 const {doc,ui,settings}=await page('src/popup.html',x.api);
 let scrolls=0,opens=0;
 settings.showModal=()=>{settings.setAttribute('open','');opens++;};
 ui.card.scrollIntoView=options=>{assert.equal(options.block,'start');scrolls++;};
 await x.emit('0.0.60');
 ui.banner.querySelector('[data-open-update]').click();
 assert.equal(opens,1);assert.equal(scrolls,1);assert.equal(settings.open,true);
 ui.banner.querySelector('[data-open-update]').click();
 assert.equal(opens,1);assert.equal(scrolls,2);
 assert.deepEqual(x.calls,[]);
});

test('release notes are readable in both views, older versions collapse, Later never starts update',async()=>{
 const {setLocale}=await import('../src/i18n.mjs');
 const x=fixture({granted:true});x.setRelease('0.0.61');
 const note=(version,previousVersion)=>({version,previousVersion,publishedAt:'2026-12-19',locales:Object.fromEntries(['en','zh-CN','zh-TW','ja'].map(l=>[l,{features:[l+' <img src=x onerror=alert(1)>'],improvements:[],fixes:[]}]))});
 x.setNotes([note('0.0.61','0.0.60'),note('0.0.60','0.0.59')]);
 try{
  for(const lang of ['en','zh-CN','zh-TW','ja']){
   setLocale(lang);
   for(const [path,inline] of [['src/popup.html',false],['src/library.html',true]]){
    const {ui}=await page(path,x.api,inline);
    const notes=ui.card.querySelector('[data-notes]');
    assert.equal(notes.hidden,false);
    assert.match(notes.textContent,new RegExp(lang+' <img'));
    assert.equal(notes.querySelector('img'),null);
    assert.equal(notes.querySelectorAll('details').length,1);
    assert.equal(notes.querySelector('details').open,false);
    assert.equal(install(ui).hidden,false);
    ui.card.querySelector('[data-later]').click();await tick();assert.equal(ui.banner.hidden,true);
    assert.deepEqual(x.calls,[]);
   }
  }
 }finally{setLocale('zh-CN');}
});
test('fallback notes cannot block a native staged update',async()=>{
 const x=fixture();const {ui}=await page('src/library.html',x.api,true);
 await x.emit('0.0.60');
 assert.equal(ui.card.querySelector('[data-notes]').hidden,false);
 assert.match(ui.card.querySelector('[data-notes]').textContent,/暂无版本说明/);
 assert.equal(install(ui).hidden,false);
});
