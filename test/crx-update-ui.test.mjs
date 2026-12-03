import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {installAbout,installSettings} from '../src/about.mjs';
import {installCrxUpdateUI} from '../src/crx-update-ui.mjs';

const manifest={version:'0.0.59',update_url:'https://assets.swordlab.dev/orna/crx/update.xml'};
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
function fixture({stored,installed=manifest}={}){
 const listeners=[],changes=[],calls=[];
 let result,fail=false,reply;
 const runtime={getManifest:()=>installed,onUpdateAvailable:{addListener:fn=>listeners.push(fn)},
   requestUpdateCheck:fn=>{calls.push('check');reply=fn;},
   reload:()=>{calls.push('reload');if(fail)throw Error('reload');}};
 const api={runtime,storage:{session:{get:async()=>stored??{},set:async value=>{stored={...stored,...value};}},onChanged:{addListener:fn=>changes.push(fn)}}};
 return {api,calls,emit:version=>listeners.forEach(fn=>fn({version})),
   reply:(status,version,error)=>{runtime.lastError=error?{message:error}:undefined;reply(status,version?{version}:undefined);runtime.lastError=undefined;},
   failReload:()=>{fail=true;},get stored(){return stored;}};
}
async function page(path,api,inline=false){
 const doc=new JSDOM(await readFile(path,'utf8')).window.document;
 const settings=installSettings(doc,undefined,async()=>({ok:true}),{inline,manifest:api.runtime.getManifest()});
 const about=installAbout(doc,api.runtime.getManifest());
 const ui=installCrxUpdateUI(doc,api);
 return {doc,settings,about,ui};
}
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
test('manual check handles no update, throttling and failure without reporting false success',async()=>{
 const x=fixture(),{ui}=await page('src/popup.html',x.api);
 const check=ui.card.querySelector('[data-check]');
 const status=()=>ui.card.dataset.state;
 check.click();assert.equal(status(),'checking');assert.equal(check.disabled,true);
 x.reply('no_update');await tick();assert.equal(status(),'current');
 check.click();x.reply('throttled');await tick();assert.equal(status(),'throttled');
 check.click();x.reply(undefined,undefined,'network');await tick();assert.equal(status(),'check-error');
 assert.deepEqual(x.calls,['check','check','check']);
 assert.equal(ui.banner.hidden,true);
});
test('only a browser-confirmed newer version offers activation; update event wins over concurrent check',async()=>{
 const x=fixture(),{ui}=await page('src/library.html',x.api,true);
 const check=ui.card.querySelector('[data-check]');
 check.click();x.emit('0.0.58');assert.equal(ui.banner.hidden,true);
 x.emit('0.0.60');x.reply('no_update');await tick();
 assert.equal(ui.card.dataset.state,'available');
 assert.equal(ui.card.querySelector('[data-target-version]').textContent,'0.0.60');
 assert.equal(ui.banner.hidden,false);
 assert.deepEqual(x.calls,['check']);
 ui.card.querySelector('[data-install]').click();
 assert.equal(ui.card.dataset.state,'restarting');
 assert.deepEqual(x.calls,['check','reload']);
});
test('requestUpdateCheck update_available is sufficient, retry after activation error',async()=>{
 const x=fixture(),{ui}=await page('src/popup.html',x.api);
 ui.card.querySelector('[data-check]').click();x.reply('update_available','0.0.60');await tick();
 assert.equal(ui.card.dataset.state,'available');
 x.failReload();ui.card.querySelector('[data-install]').click();
 assert.equal(ui.card.dataset.state,'install-error');
 assert.equal(ui.card.querySelector('[data-install]').hidden,false);
 assert.deepEqual(x.calls,['check','reload']);
});
test('pending version survives closing/reopening a UI in the same extension session',async()=>{
 const x=fixture(),first=await page('src/popup.html',x.api);
 x.emit('0.0.60');await tick();assert.equal(first.ui.card.dataset.state,'available');
 const y=fixture({stored:x.stored}),second=await page('src/library.html',y.api,true);
 await tick();assert.equal(second.ui.card.dataset.state,'available');
 assert.deepEqual(y.calls,[]);
});
test('unpacked builds retain the informational About card',async()=>{
 const x=fixture();x.api.runtime.getManifest=()=>({version:'0.0.59'});
 const {ui,settings,about}=await page('src/library.html',x.api,true);
 assert.equal(ui,null);assert.equal(settings.querySelector('#settings-update'),null);
 assert.ok(about.querySelector('.about-version-card'));
});

test('modern callback shape, stale versions and dismissal do not lose the settings action',async()=>{
 const x=fixture(),{ui}=await page('src/popup.html',x.api);
 const check=ui.card.querySelector('[data-check]');
 check.click();x.reply('update_available','0.0.59');await tick();
 assert.equal(ui.card.dataset.state,'check-error');
 assert.equal(ui.banner.hidden,true);
 check.click();x.reply({status:'update_available',version:'0.0.60'});await tick();
 assert.equal(ui.card.dataset.state,'available');
 ui.banner.querySelector('[data-dismiss]').click();
 assert.equal(ui.banner.hidden,true);
 assert.equal(ui.card.querySelector('[data-install]').hidden,false);
 x.emit('0.0.61');await tick();
 assert.equal(ui.banner.hidden,false);
 assert.equal(ui.card.querySelector('[data-target-version]').textContent,'0.0.61');
 assert.ok(x.calls.every(call=>call==='check'));
});
test('full library scroll spy sees the CRX section and About remains last',async()=>{
 const {installSettingsNavigation}=await import('../src/settings-navigation.mjs');
 const x=fixture(),{doc,settings}=await page('src/library.html',x.api,true);
 const ids=['general','appearance','permissions','cloud','backup','update','about'];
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
 let opened=0;assert.equal(openSettingsRoute('#settings-update',()=>{opened++;nav.reset();},nav),true);
 assert.equal(opened,1);
 assert.equal(scroll.scrollTop,750);
 assert.equal(doc.querySelector('#settings-nav [aria-current="location"]').dataset.settingsSection,'update');
});

test('show the red count only for a newer browser-confirmed release, in both settings layouts',async()=>{
 for(const [path,inline] of [['src/library.html',true],['src/popup.html',false]]){
  const x=fixture(),{doc,ui}=await page(path,x.api,inline);
  const badge=doc.querySelector('[data-update-badge]');
  assert.equal(doc.querySelectorAll('[data-update-badge]').length,1);
  assert.ok(badge.hidden);
  assert.equal(badge.textContent,'1');
  assert.ok(badge.closest(inline?'[data-settings-section="update"]':'#settings-update'));
  x.emit('0.0.59');assert.ok(badge.hidden);
  x.emit('0.0.60');assert.equal(badge.hidden,false);
  assert.equal(ui.banner.hidden,false);
  assert.ok(ui.banner.classList.contains('crx-update-pop'));
  ui.banner.querySelector('[data-dismiss]').click();
  assert.equal(ui.banner.hidden,true);
  assert.equal(badge.hidden,false);
  x.emit('0.0.61');assert.equal(ui.banner.hidden,false);
  assert.equal(badge.textContent,'1');
 }
});

test('dismissed pop stays dismissed across views while pending badge remains, and installed version clears both',async()=>{
 const x=fixture(),first=await page('src/popup.html',x.api);
 x.emit('0.0.60');await tick();
 first.ui.banner.querySelector('[data-dismiss]').click();await tick();
 const y=fixture({stored:x.stored}),second=await page('src/library.html',y.api,true);
 await tick();
 assert.equal(second.ui.banner.hidden,true);
 assert.equal(second.doc.querySelector('[data-update-badge]').hidden,false);
 assert.equal(second.ui.card.querySelector('[data-install]').hidden,false);
 y.emit('0.0.61');assert.equal(second.ui.banner.hidden,false);
 const z=fixture({stored:x.stored,installed:{...manifest,version:'0.0.60'}});
 const updated=await page('src/library.html',z.api,true);
 await tick();
 assert.equal(updated.ui.banner.hidden,true);
 assert.equal(updated.doc.querySelector('[data-update-badge]').hidden,true);
});
