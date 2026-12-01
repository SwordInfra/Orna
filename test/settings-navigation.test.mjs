import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {installSettings} from '../src/about.mjs';

test('full settings has separate navigation and six ordered nonduplicated sections',async()=>{
  const doc=new JSDOM(await readFile('src/library.html','utf8')).window.document;
  const dialog=installSettings(doc,undefined,async()=>({ok:true}),{inline:true});
  const ids=['general','appearance','permissions','cloud','backup','about'];
  const nav=doc.querySelector('#settings-nav');
  assert.ok(nav?.hidden);
  assert.equal(nav.querySelector('#exit-settings'),null);
  const back=doc.querySelector('.site-header #exit-settings');
  assert.ok(back?.hidden);
  assert.equal(back.querySelector('span').textContent,'我的记录');
  assert.equal(back.getAttribute('href'),'library.html#records');
  const account=new JSDOM(await readFile('src/account.html','utf8')).window.document;
  assert.equal(back.className,account.querySelector('#account-back').className);
  assert.equal(back.innerHTML,account.querySelector('#account-back').innerHTML);
  assert.equal(doc.querySelector('.site-header .brand').innerHTML,account.querySelector('.site-header .brand').innerHTML);
  assert.deepEqual([...nav.querySelectorAll('[data-settings-section]')].map(b=>b.dataset.settingsSection),ids);
  assert.deepEqual([...dialog.querySelectorAll(':scope > .settings-card')].map(s=>s.id),ids.map(id=>'settings-'+id));
  for(const [control,section] of [['#ui-language','general'],['#ui-theme','appearance'],['#settings-file-access','permissions'],['[data-cover-authorization]','permissions'],['#settings-cloud-mode','cloud'],['#export-backup','backup'],['#import-backup','backup'],['#open-about','about']]){
    assert.equal(doc.querySelectorAll(control).length,1);
    assert.ok(doc.querySelector('#settings-'+section).querySelector(control),control);
  }
});

test('scroll spy selects crossed section and final section at bottom, never final at top',async()=>{
  const {sectionAtScroll}=await import('../src/settings-navigation.mjs');
  const positions=[24,140,260,410,590,790];
  assert.equal(sectionAtScroll(positions,0,360),0);
  assert.equal(sectionAtScroll(positions,130,360),1);
  assert.equal(sectionAtScroll(positions,250,360),2);
  assert.equal(sectionAtScroll(positions,360,360),5);
  assert.equal(sectionAtScroll(positions,0,0),0);
});

test('short settings page can highlight sections that cannot reach the viewport top',async()=>{
  const {sectionAtScroll}=await import('../src/settings-navigation.mjs');
  const positions=[24,140,260,410,590,790];
  const seen=new Set(Array.from({length:361},(_,top)=>sectionAtScroll(positions,top,360,500)));
  assert.deepEqual([...seen],[0,1,2,3,4,5]);
});

test('anchor clicks and manual scrolling keep one active item, including reduced motion',async()=>{
  const {installSettingsNavigation}=await import('../src/settings-navigation.mjs');
  const doc=new JSDOM(await readFile('src/library.html','utf8')).window.document;
  const dialog=installSettings(doc,undefined,async()=>({ok:true}),{inline:true});
  const scroll=doc.querySelector('#view-settings');
  scroll.hidden=false;
  doc.defaultView.matchMedia=()=>({matches:true});
  Object.defineProperties(scroll,{scrollHeight:{value:860},clientHeight:{value:500}});
  const positions=[24,140,260,410,590,790];
  scroll.getBoundingClientRect=()=>({top:0});
  [...dialog.querySelectorAll(':scope > .settings-card')].forEach((section,i)=>{
    section.getBoundingClientRect=()=>({top:positions[i]-scroll.scrollTop});
  });
  scroll.scrollTo=({top,behavior})=>{
    assert.equal(behavior,'instant');
    scroll.scrollTop=top;
    scroll.dispatchEvent(new doc.defaultView.Event('scroll'));
    scroll.dispatchEvent(new doc.defaultView.Event('scrollend'));
  };
  const nav=installSettingsNavigation(doc);
  const active=()=>[...doc.querySelectorAll('#settings-nav [aria-current="location"]')].map(b=>b.dataset.settingsSection);
  nav.reset();
  assert.deepEqual(active(),['general']);
  doc.querySelector('[data-settings-section="backup"]').click();
  assert.equal(scroll.scrollTop,360);
  assert.deepEqual(active(),['backup']);
  scroll.scrollTop=200;
  scroll.dispatchEvent(new doc.defaultView.Event('scroll'));
  assert.deepEqual(active(),['cloud']);
  scroll.scrollTop=360;
  scroll.dispatchEvent(new doc.defaultView.Event('scroll'));
  assert.deepEqual(active(),['about']);
  nav.reset();
  assert.equal(scroll.scrollTop,0);
  assert.deepEqual(active(),['general']);
});
