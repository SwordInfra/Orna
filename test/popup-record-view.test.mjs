import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {createEditableTitle} from '../src/rename-ui.mjs';
import {createRecordReadActions} from '../src/record-actions.mjs';
import {createPopupMenus,renderPopupViews,updatePopupProgress} from '../src/popup-record-view.mjs';

const book={id:'one',title:'Paper',kind:'pdf',url:'https://example.org/a.pdf',tracked:true,shelfId:'reading',progress:{page:7}};
const tick=()=>new Promise(resolve=>setTimeout(resolve,5));

test('popup filters count tracked records and use the same status names as the rows',()=>{
  const doc=new JSDOM().window.document;
  let view;
  renderPopupViews(doc.body,[book,{tracked:true},{tracked:true,readingStatus:'finished'},{tracked:false}],'reading',v=>view=v);
  const filters=[...doc.querySelectorAll('[data-reading-view]')];
  assert.deepEqual(filters.map(n=>n.getAttribute('aria-label')),['全部 · 3','未读 · 1','阅读中 · 1','已读完 · 1']);
  assert.equal(filters[2].getAttribute('aria-pressed'),'true');
  filters[1].click();
  assert.equal(view,'unread');
});

test('popup progress follows newly available page counts and drops stale or unknown totals',()=>{
  const doc=new JSDOM().window.document;
  const bar=()=>doc.querySelector('[role=progressbar]');
  updatePopupProgress(doc.body,book);
  assert.equal(bar(),null);
  updatePopupProgress(doc.body,book,{pageCount:28});
  assert.equal(bar().getAttribute('aria-valuenow'),'25');
  updatePopupProgress(doc.body,book,{pageCount:14});
  assert.equal(bar().firstChild.style.width,'50%');
  assert.equal(doc.querySelectorAll('[role=progressbar]').length,1);
  updatePopupProgress(doc.body,book,{pageCount:14,url:'stale.pdf'});
  assert.equal(bar(),null);
});

test('popup reuses open and title controls, loads each category picker on demand and releases it',async()=>{
  const doc=new JSDOM().window.document;
  const calls=[];
  const {button}=createRecordReadActions(doc,book,doc.createElement('span'),()=>calls.push('open'),{compact:true});
  const editorForm=doc.createElement('form');
  const title=createEditableTitle(doc,book,{editorForm,onSave:value=>calls.push(value)});
  let reads=0;
  const [status,more]=createPopupMenus(doc,book,{
    title,button,editorForm,onStatus:v=>calls.push(v),onMove:id=>calls.push(id),
    getShelves:async()=>[{id:'reading'}, {id:'s'+ ++reads,name:'Science'}],
    createCategory:async name=>({category:{id:'new',name}})
  });
  doc.body.append(title,status,more);
  const click=selector=>more.querySelector(selector).click();
  status.open=true;
  status.querySelector('[data-reading-status=finished]').click();
  more.open=true;
  click('.compact-open');
  assert.equal(more.open,false);
  more.open=true;
  click('[data-menu-action=rename]');
  const input=more.querySelector('.inline-title-input');
  assert.equal(more.open,true);
  assert.equal(editorForm.hidden,false);
  assert.equal(doc.activeElement,input);
  input.value='discard';
  input.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown',{key:'Escape'}));
  assert.equal(editorForm.hidden,true);
  assert.equal(more.open,false);
  more.open=true;
  click('[data-menu-action=rename]');
  input.value='Renamed';
  input.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown',{key:'Enter',isComposing:true}));
  assert.deepEqual(calls,['finished','open']);
  const confirm=editorForm.querySelector('button');
  confirm.focus();
  confirm.click();
  await tick();
  assert.equal(more.open,false);
  assert.equal(reads,0);
  for(const n of [1,2,3]){
    more.open=true;
    click('[data-move-category]');
    await tick();
    assert.equal(reads,n);
    assert.equal(more.querySelector('.category-popover').hidden,false);
    if(n===1) click('[data-option-id=s1]');
    if(n===2) more.open=false;
    if(n===3){
      click('.category-footer-action');
      const name=more.querySelector('.category-create input');
      assert.equal(doc.activeElement,name);
      name.value='New';
      name.dispatchEvent(new doc.defaultView.Event('input'));
      click('.category-create-submit');
    }
    await tick();
    assert.equal(more.querySelector('.category-picker'),null);
  }
  assert.deepEqual(calls,['finished','open','Renamed','s1','new']);
});

test('short popup viewports leave the trigger reachable and limit the category list',async()=>{
  const {positionReadingMenu}=await import('../src/reading-status-ui.mjs');
  const doc=new JSDOM('<body class="popup"><details open><summary></summary><div class="reading-menu-panel"></div></details></body>').window.document;
  const menu=doc.querySelector('details');
  const panel=doc.querySelector('div');
  doc.defaultView.innerHeight=360;
  menu.querySelector('summary').getBoundingClientRect=()=>({top:175,bottom:207,right:400});
  Object.defineProperty(panel,'offsetHeight',{get:()=>Math.min(275,parseFloat(panel.style.maxHeight)||275)});
  positionReadingMenu(menu);
  assert.equal(panel.style.maxHeight,'159px');
  assert.equal(panel.style.top,'10px');
  doc.defaultView.innerHeight=512;
  positionReadingMenu(menu);
  assert.equal(panel.style.maxHeight,'275px');
  assert.equal(panel.style.top,'213px');
  doc.defaultView.innerHeight=720;
  Object.defineProperty(doc.body,'clientHeight',{value:512});
  menu.querySelector('summary').getBoundingClientRect=()=>({top:386,bottom:418,right:400});
  positionReadingMenu(menu);
  assert.equal(panel.style.top,'105px');
});
