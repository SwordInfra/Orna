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
        days:[{date:today,seconds:1800}],trend:[{date:today,seconds:period==='year'?120:1800}]};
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
    const cell=root.querySelector('[data-date="'+today+'"]');
    cell.dispatchEvent(new dom.window.MouseEvent('mouseenter'));
    const tooltip=root.querySelector('[role="tooltip"]');
    assert.equal(tooltip.hidden,false);
    assert.match(tooltip.textContent,/30 min/);
    cell.dispatchEvent(new dom.window.MouseEvent('mouseleave'));
    assert.equal(tooltip.hidden,true);
    cell.focus();
    assert.equal(tooltip.hidden,false);
    cell.blur();
    assert.equal(tooltip.hidden,true);
    const column=root.querySelector('.activity-bar-column');
    column.dispatchEvent(new dom.window.MouseEvent('mouseenter'));
    assert.match(tooltip.textContent,/2 min/);
    assert.equal(tooltip.hidden,false);
    dom.window.dispatchEvent(new dom.window.Event('scroll'));
    assert.equal(tooltip.hidden,false,'scrolling repositions a hovered tooltip rather than dismissing it');
    assert.match(root.querySelector('.activity-axis').textContent,/0 sec/);
    assert.deepEqual([...root.querySelectorAll('.activity-axis-label')].map(tick=>tick.textContent),['0 sec','30 sec','1 min','1 min 30 sec','2 min']);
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

test('trend scale adapts to empty, short and long reading durations',async()=>{
  const {activityTrendScale}=await import('../src/reading-activity-ui.mjs');
  for(const values of [[],[0],[17],[400],[1800],[7200],[160000],[9000000]]){
    const {max,ticks}=activityTrendScale(values);
    assert.ok(max>=Math.max(0,...values));
    assert.equal(ticks[0],0);
    assert.equal(ticks.at(-1),max);
    assert.ok(ticks.length>=2&&ticks.length<=5);
    assert.ok(ticks.every((tick,i)=>!i||tick-ticks[i-1]===ticks[1]));
  }
  assert.ok(activityTrendScale([7200]).max>activityTrendScale([17]).max);
});
