import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {readFile} from 'node:fs/promises';
import {paginateRecords} from '../src/record-pagination.mjs';
import {installRecordView} from '../src/record-card.mjs';
import {createLibraryRecordSource,createLibraryReadingGroup} from '../src/record-presentation.mjs';
import {createEditableTitle} from '../src/rename-ui.mjs';
import {createReadingStatusMenu} from '../src/reading-status-ui.mjs';

const book={id:'b',tracked:true,title:'Long PDF title',kind:'pdf',type:'online',url:'https://example.org/a.pdf',progress:{page:30,pageCount:100},readingStatus:'reading'};
const doc=()=>new JSDOM('',{url:'https://example.org'}).window.document;

test('view preference defaults to list, persists on switch and restores; filter controls stay outside scroll',async()=>{
  const d=new JSDOM(await readFile('src/library.html','utf8'),{url:'https://example.org'}).window.document;
  const group=d.querySelector('#record-view-switch'),storage=d.defaultView.localStorage;
  assert.ok(group.closest('#records-header'));
  const selected=[];
  const view=installRecordView(group,storage,v=>selected.push(v));
  assert.equal(view.value,'list');
  group.querySelector('[data-record-view=grid]').click();
  assert.equal(view.value,'grid');
  assert.equal(group.querySelector('[data-record-view=grid]').getAttribute('aria-pressed'),'true');
  assert.deepEqual(selected,['grid']);
  assert.equal(installRecordView(group,storage,()=>{}).value,'grid');
});
test('card pagination uses 24 records; list still uses 10 and order is unchanged',()=>{
  const records=Array.from({length:51},(_,i)=>({...book,id:String(i),lastOpenedAt:i}));
  assert.equal(paginateRecords(records,1).items.length,10);
  const first=paginateRecords(records,1,24),second=paginateRecords(records,2,24);
  assert.equal(first.items.length,24);
  assert.equal(first.items[0].id,'50');
  assert.equal(second.items[0].id,'26');
  assert.equal(second.end,48);
  assert.equal(paginateRecords(records,9,24).page,3);
});
test('shared source and reading group show real progress, canonical cloud state and compact URL',()=>{
  const d=doc();
  const source=createLibraryRecordSource(d,book,{pdfStorageStatus:{status:'stored',title:book.title}});
  assert.equal(source.querySelector('.pdf-cloud-icon').dataset.status,'stored');
  assert.equal(source.querySelector('.file-origin').textContent,'example.org/a.pdf');
  assert.equal(source.querySelector('.file-origin').title,book.url);
  assert.ok(source.querySelector('.record-copy'));
  const progress=createLibraryReadingGroup(d,book,{},{statusMenu:createReadingStatusMenu(d,book,{onStatus(){}})});
  assert.equal(progress.querySelector('.pdf-reading-progress').textContent,'第 30 / 100 页');
  assert.equal(progress.querySelector('.record-progress-percent').textContent,'30%');
  assert.equal(progress.querySelector('[role=progressbar]').getAttribute('aria-valuenow'),'30');
  assert.ok(progress.querySelector('.record-status-menu'));
  const unknown=createLibraryReadingGroup(d,{...book,progress:{page:30}},{});
  assert.equal(unknown.querySelector('[role=progressbar]'),null);
  const web=createLibraryRecordSource(d,{...book,kind:'web',url:'https://example.org/private?q=secret'});
  assert.equal(web.querySelector('.file-origin').textContent,'example.org/private');
  assert.equal(web.querySelector('.pdf-cloud-icon'),null);
});
test('card title opens and adjacent pencil renames; grouped menu keeps remaining actions',async()=>{
  const d=doc();let opens=0;const changes=[];
  const title=createEditableTitle(d,book,{onOpen:()=>opens++,onSave:async value=>changes.push(value)});
  d.body.append(title);
  title.querySelector('.record-title-link').click();
  assert.equal(opens,1);
  const menu=createReadingStatusMenu(d,book,{combined:true,onStatus:s=>changes.push(s),onDetails:()=>changes.push('details'),onRemove:()=>changes.push('remove'),categoryMount:d.createElement('div')});
  d.body.append(menu);
  assert.ok(menu.classList.contains('record-more-menu'));
  assert.equal(menu.querySelector('[data-menu-action=rename]'),null);
  assert.equal(title.querySelector('.title-edit-button').hidden,false);
  title.querySelector('.title-edit-button').click();
  assert.equal(opens,1);
  assert.equal(title.dataset.editing,'true');
  const input=title.querySelector('input');input.value='Renamed';
  input.dispatchEvent(new d.defaultView.KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
  await new Promise(r=>setTimeout(r,0));
  assert.equal(title.querySelector('.record-title-link').textContent,'Renamed');
  assert.equal(title.querySelector('.title-edit-button').hidden,false);
  menu.querySelector('[data-reading-status=finished]').click();
  menu.querySelector('[data-menu-action=details]').click();
  menu.querySelector('.danger').click();
  assert.deepEqual(changes,['Renamed','finished','details','remove']);
});
test('card CSS uses four columns at desktop and shared theme tokens',async()=>{
  const css=await readFile('src/styles.css','utf8');
  assert.match(css,/\.record-grid\s*\{[^}]*grid-template-columns:\s*repeat\(4,minmax\(0,1fr\)\)/);
  assert.match(css,/\.record-card\s*\{[^}]*background:\s*var\(--card\)/);
});

test('card overflow trigger uses a fixed-vector three-dot icon instead of a font glyph',()=>{
  const d=doc();
  const card=createReadingStatusMenu(d,book,{combined:true,onStatus(){}});
  const trigger=card.querySelector('summary');
  const svg=trigger.querySelector('svg.card-more-icon');
  assert.ok(svg);
  assert.equal(svg.getAttribute('viewBox'),'0 0 16 16');
  assert.equal(svg.getAttribute('aria-hidden'),'true');
  assert.equal(trigger.textContent,'');
  assert.equal(svg.querySelectorAll('circle').length,3);
  for(const circle of svg.querySelectorAll('circle')){
    const x=Number(circle.getAttribute('cx')),y=Number(circle.getAttribute('cy')),r=Number(circle.getAttribute('r'));
    assert.ok(x-r>0&&x+r<16&&y-r>0&&y+r<16);
  }
  assert.ok(trigger.getAttribute('aria-label'));
  assert.equal(createReadingStatusMenu(d,book,{onRemove(){}}).querySelector('summary').textContent,'⋯');
});

test('card menu separates details, reading state, category and destructive actions',()=>{
  const d=doc();
  const card=createReadingStatusMenu(d,book,{combined:true,onStatus(){},onDetails(){},onRemove(){},categoryMount:d.createElement('div')});
  const panel=card.querySelector('.reading-menu-panel');
  assert.equal(panel.querySelector('.reading-menu-header'),null);
  const children=[...panel.children];
  assert.deepEqual(children.map(n=>n.className),['menu-action','card-menu-divider','card-menu-status-group','card-menu-divider','menu-action move-category-action','', 'card-menu-divider','menu-action danger']);
  const group=panel.querySelector('.card-menu-status-group');
  assert.equal(group.getAttribute('role'),'group');
  assert.equal(group.getAttribute('aria-label'),'阅读状态');
  assert.equal(group.querySelector('.card-menu-section-title').textContent,'阅读状态');
  assert.deepEqual([...group.querySelectorAll('[data-reading-status]')].map(n=>n.dataset.readingStatus),['unread','reading','finished']);
  assert.equal(group.querySelectorAll('.selected').length,1);
  assert.equal(group.querySelector('.selected').dataset.readingStatus,'reading');
  assert.ok(panel.querySelector('[data-menu-action=details] svg.menu-action-icon'));
  assert.ok(panel.querySelector('.move-category-action .card-menu-chevron'));
  assert.ok(panel.querySelector('.danger .menu-action-icon'));
});
