import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {installReadingActivity} from '../src/reading-activity-ui.mjs';
import {readingDate} from '../src/reading-activity.mjs';
import {setLocale} from '../src/i18n.mjs';

test('activity dashboard defaults to month and keeps global time, calendar and rolling trend on period switches',async()=>{
  const dom=new JSDOM(await readFile(new URL('../src/library.html',import.meta.url),'utf8'));
  const root=dom.window.document.getElementById('view-activity');
  try{
    setLocale('en');
    const calls=[],today=readingDate(Date.now()),cloud=[];
    const view=installReadingActivity(root,{onCloudChange:state=>cloud.push(state),loadSummary:async period=>{
      calls.push(period);
      return {first:today,last:today,cloud:'synced',seconds:1800,activeDays:2,totalSeconds:3600,
        days:[{date:today,seconds:1800}],trend:[{date:today,seconds:period==='year'?120:1800}]};
    }});
    await view.refresh();
    assert.deepEqual(calls,['month']);
    assert.deepEqual(cloud,['synced']);
    assert.equal(root.querySelector('.activity-value').textContent,'30 min');
    assert.deepEqual([...root.querySelectorAll('.activity-value b')].map(x=>x.textContent),['30','2','0','0']);
    assert.equal(root.querySelectorAll('.activity-metric .activity-label svg').length,4);
    assert.equal(root.querySelector('[aria-current=date]').dataset.date,today);
    root.querySelector('[data-period="year"]').click();
    await Promise.resolve();
    assert.deepEqual(calls,['month','year']);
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
    const mean=root.querySelector('#activity-average');
    assert.match(mean.textContent,/2 min/);
    const original=mean.textContent;
    column.dispatchEvent(new dom.window.MouseEvent('mouseenter'));
    assert.match(tooltip.textContent,/2 min/);
    assert.equal(tooltip.hidden,false);
    dom.window.dispatchEvent(new dom.window.Event('scroll'));
    assert.equal(tooltip.hidden,false,'scrolling repositions a hovered tooltip rather than dismissing it');
    assert.equal(mean.textContent,tooltip.textContent);
    root.getBoundingClientRect=()=>({top:62,bottom:540,height:478});
    column.getBoundingClientRect=()=>({top:25,bottom:56,width:20,height:31,left:400,right:420});
    root.dispatchEvent(new dom.window.Event('scroll'));
    assert.equal(tooltip.hidden,true,'a scrolled-out target cannot leave its tooltip over the header');
    assert.equal(mean.textContent,original);
    column.dispatchEvent(new dom.window.MouseEvent('mouseleave'));
    assert.equal(mean.textContent,original);
    assert.match(root.querySelector('.activity-axis').textContent,/0 sec/);
    assert.deepEqual([...root.querySelectorAll('.activity-axis-label')].map(tick=>tick.textContent),['0 sec','30 sec','1 min','1 min 30 sec','2 min']);
  }finally{dom.window.close();setLocale('zh-CN');}
});


test('book counts use the current shelf, not new enrollments, metadata edits or stale status, and count completions once',async testContext=>{
  const dom=new JSDOM(await readFile(new URL('../src/library.html',import.meta.url),'utf8'));
  try{
    const root=dom.window.document.getElementById('view-activity');
    const now=new Date(2026,11,27,12).getTime(),today=readingDate(now),previous=now-2*86400000;
    testContext.mock.method(Date,'now',()=>now);
    const view=installReadingActivity(root,{loadSummary:async period=>({
      first:period==='year'?readingDate(previous):today,last:today,seconds:3720,activeDays:1,
      days:[{date:today,seconds:3720}],trend:[{date:readingDate(previous),seconds:120},{date:today,seconds:0}]
    })});
    const read={tracked:true,readingStatus:'reading',firstOpenedAt:previous-10000,lastOpenedAt:previous};
    const books=[
      {...read,id:'progress',progress:{operationAt:now,page:3}},
      {...read,id:'old',libraryFieldTimes:{title:now}},
      {...read,id:'new',firstOpenedAt:now,lastOpenedAt:now,readingStatus:'unread'},
      {...read,id:'reset',lastOpenedAt:now,readingStatus:'unread',readingStatusReset:{at:now,seconds:30},readSeconds:30},
      {...read,id:'removed',tracked:false,lastOpenedAt:now},
      {...read,id:'local',readingStatus:'finished',lastOpenedAt:now,finishedAt:now},
      {...read,id:'remote',readingStatus:'finished',libraryFieldTimes:{reading_status:now}},
      {...read,id:'reread',readingStatus:'finished',lastOpenedAt:now,finishedAt:previous}
    ];
    await view.refresh(books);
    const values=()=>[...root.querySelectorAll('.activity-value')].map(n=>n.textContent);
    assert.deepEqual(values(),['1 小时 2 分钟','1 天','4 本','2 本']);
    assert.deepEqual([...root.querySelectorAll('.activity-value b')].map(n=>n.textContent),['1','2','1','4','2']);
    assert.equal(root.querySelector('#activity-average').textContent,'日均 1 分钟');
    assert.equal(root.querySelector('.activity-bar-column:last-child .activity-bar-label').textContent,'今天');
    root.querySelector('[data-period="year"]').click();
    await Promise.resolve();
    assert.deepEqual(values().slice(2),['5 本','3 本']);
    const calendarDay=root.querySelector('.activity-cell'),bar=root.querySelector('.activity-bar-column');
    await view.refresh([]);
    assert.deepEqual(values().slice(2),['0 本','0 本']);
    assert.ok(root.querySelector('.activity-cell')===calendarDay,'a refreshed shelf keeps unchanged calendar cells');
    assert.ok(root.querySelector('.activity-bar-column')===bar,'a refreshed shelf keeps unchanged bars');
  }finally{dom.window.close();}
});

test('a narrow calendar splits at July without reloading summaries, changing order or losing keyboard navigation',async()=>{
  const dom=new JSDOM(await readFile(new URL('../src/library.html',import.meta.url),'utf8'));
  try{
    let change,calls=0;
    const media={matches:false,addEventListener:(_,listener)=>{change=listener;}};
    dom.window.matchMedia=()=>media;
    const root=dom.window.document.getElementById('view-activity');
    const days=Array.from({length:365},(_,i)=>({date:readingDate(new Date(2026,0,i+1)),seconds:0}));
    [0,15,16,34,35,59,60].forEach((minutes,i)=>{days[i].seconds=minutes*60;});
    const view=installReadingActivity(root,{loadSummary:async()=>{
      calls++;
      return {first:days[0].date,last:days.at(-1).date,seconds:0,activeDays:0,days,trend:days.slice(-30)};
    }});
    await view.refresh([]);
    const calendar=root.querySelector('#activity-calendar');
    assert.equal(calendar.style.getPropertyValue('--activity-weeks'),'53');
    assert.deepEqual([...calendar.querySelectorAll('.activity-cell')].slice(0,7).map(day=>day.dataset.level),['0','1','2','2','3','3','4']);
    assert.equal(calendar.querySelectorAll('.activity-month').length,12);
    assert.equal(calendar.querySelectorAll('.activity-weekday').length,4);
    const june=calendar.querySelector('[data-date="2026-06-30"]');
    const july=calendar.querySelector('[data-date="2026-07-01"]');
    media.matches=true;change();
    assert.equal(calls,1);
    assert.equal(calendar.style.getPropertyValue('--activity-weeks'),'27');
    assert.equal(calendar.querySelectorAll('.activity-weekday').length,8);
    assert.equal(july.style.gridColumn,'2');
    assert.ok(Number(july.style.gridRow)>9);
    june.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true}));
    assert.equal(dom.window.document.activeElement,july);
    media.matches=false;change();
    assert.equal(calendar.querySelectorAll('.activity-weekday').length,4);
    assert.equal(calendar.querySelectorAll('.activity-cell').length,365);
    assert.ok(Number(july.style.gridColumn)>25);
    assert.ok(Number(july.style.gridRow)<=8);
  }finally{dom.window.close();}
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
