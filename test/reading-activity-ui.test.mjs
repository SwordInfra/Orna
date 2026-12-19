import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {installReadingActivity} from '../src/reading-activity-ui.mjs';
import {readingDate} from '../src/reading-activity.mjs';
import {setLocale} from '../src/i18n.mjs';

test('activity dashboard uses the bounded summary loader, supports period switches and displays only global metrics',async()=>{
  const dom=new JSDOM(await readFile(new URL('../src/library.html',import.meta.url),'utf8'));
  const root=dom.window.document.getElementById('view-activity');
  try{
    setLocale('en');
    const calls=[],today=readingDate(Date.now());
    const view=installReadingActivity(root,{loadSummary:async period=>{
      calls.push(period);
      return {first:today,last:today,seconds:1800,activeDays:2,totalSeconds:3600,
        days:[{date:today,seconds:1800}],trend:[{date:period==='year'?today.slice(0,7):today,seconds:1800}]};
    }});
    await view.refresh();
    assert.deepEqual(calls,['week']);
    assert.equal(root.querySelector('.activity-value').textContent,'30 min');
    assert.equal(root.querySelector('#activity-recent'),null);
    assert.deepEqual([...root.querySelectorAll('.activity-value')].map(x=>x.textContent),['30 min','2','15 min','1 h 0 min']);
    root.querySelector('[data-period="year"]').click();
    await Promise.resolve();
    assert.deepEqual(calls,['week','year']);
    assert.equal(root.querySelector('[data-period="year"]').getAttribute('aria-pressed'),'true');
    root.querySelector('[data-date="'+today+'"]').click();
    assert.match(root.querySelector('#activity-day-detail').textContent,/30 min/);
  }finally{dom.window.close();setLocale('zh-CN');}
});


test('Reading Activity is initially hidden and access depends only on signed-in identity',async()=>{
 const dom=new JSDOM(await readFile(new URL('../src/library.html',import.meta.url),'utf8'));
 try{
  const tab=dom.window.document.querySelector('[data-view="activity"]');
  assert.equal(tab.hidden,true,'guest must never see an activity tab before account initialization');
  const {configureReadingActivityTab}=await import('../src/reading-activity-ui.mjs');
  assert.equal(configureReadingActivityTab(tab,false),false);assert.equal(tab.hidden,true);
  assert.equal(configureReadingActivityTab(tab,true),true);assert.equal(tab.hidden,false);
 }finally{dom.window.close();}
});
