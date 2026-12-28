import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {createRecordMetadata,createRecordEmptyState,pdfPageLabel} from '../src/record-presentation.mjs';
import {createReadingStatusMenu} from '../src/reading-status-ui.mjs';
import {setLocale} from '../src/i18n.mjs';

const doc=()=>new JSDOM('').window.document;
const now=new Date(2026,11,1,10,32).getTime();
const book={title:'Designing Data-Intensive Applications',kind:'pdf',type:'online',url:'https://example.org/book.pdf',progress:{version:2,page:128},openCount:12,lastOpenedAt:now,readSeconds:600};
test('approved metadata order and real page percentage; retain category and last-read time, not per-record activity statistics',()=>{
  const d=doc();
  const meta=createRecordMetadata(d,book,{pageCount:616},{category:'技术',now});
  assert.deepEqual([...meta.children].map(n=>n.className),['record-progress-line','record-progress-track','source-meta','record-meta']);
  assert.match(meta.querySelector('.record-progress-line').textContent,/第 128 \/ 616 页.*21%/);
  assert.equal(meta.querySelector('[role=progressbar]').getAttribute('aria-valuenow'),'21');
  assert.match(meta.querySelector('.record-meta').textContent,/上次打开：今天 10:32.*技术/);
  assert.equal(meta.querySelector('.record-open-count'),null);
  assert.equal(meta.querySelector('.record-duration'),null);
  assert.equal(meta.querySelector('.record-meta svg').getAttribute('aria-hidden'),'true');
  assert.ok(meta.querySelector('.source-url-group .file-origin'));
});
test('unknown total or invalid stale total is not invented; web has no progress track',()=>{
  const d=doc();
  for(const count of [undefined,100]){
    const meta=createRecordMetadata(d,book,{pageCount:count},{now});
    assert.equal(meta.querySelector('.pdf-reading-progress').textContent,'第 128 页');
    assert.equal(meta.querySelector('[role=progressbar]'),null);
  }
  const web=createRecordMetadata(d,{...book,kind:'web'},{pageCount:616},{now});
  assert.equal(web.querySelector('.source-tag').textContent,'网页');
  assert.equal(web.querySelector('[role=progressbar]'),null);
});
test('English labels and selected menu icons match approved design',()=>{
  setLocale('en');
  try{
    const d=doc();
    const menu=createReadingStatusMenu(d,{...book,readingStatus:'reading'},{onStatus(){}});
    assert.equal(menu.querySelector('[data-reading-status="reading"] .menu-action-label').textContent,'Reading');
    assert.ok(menu.querySelector('.selected .menu-check'));
    assert.equal(menu.querySelectorAll('.menu-action-icon').length,3);
    const mount=d.createElement('div');
    const more=createReadingStatusMenu(d,book,{categoryMount:mount,onRemove(){}});
    assert.equal(mount.hidden,true);
    more.querySelector('[data-move-category]').click();
    assert.equal(mount.hidden,false);
    assert.ok(more.querySelector('.danger .menu-action-icon'));
  }finally{setLocale('zh-CN');}
});

test('PDF metadata is independent of cover failure; stale metadata is ignored',()=>{
  const d=doc();
  const failed={state:'error'};
  const withCount={...book,pdfMetadata:{url:book.url,pageCount:616}};
  assert.equal(createRecordMetadata(d,withCount,failed).querySelector('.record-progress-percent').textContent,'21%');
  assert.equal(createRecordMetadata(d,{...withCount,url:'https://example.org/other.pdf'},failed).querySelector('.record-progress-percent'),null);
});

test('local PDF keeps its source type and local path independently of cloud storage',()=>{
  const local={...book,tracked:true,type:'local',url:'file:///Users/private/book.pdf',cloudLocalId:crypto.randomUUID()};
  const stored={status:'stored',title:local.title};
  for(const status of [undefined,{status:'uploading',title:local.title},stored,{status:'error',title:local.title}]){
    const meta=createRecordMetadata(doc(),local,{},{pdfStorageStatus:status});
    assert.equal(meta.querySelector('.source-tag').textContent,'本地 PDF');
    assert.equal(meta.querySelector('.file-origin').textContent,local.url);
    assert.equal(meta.querySelector('.pdf-cloud-icon').dataset.status,status?.status||'missing');
  }
  const restored=createRecordMetadata(doc(),{...local,url:''},{},{pdfStorageStatus:stored});
  assert.equal(restored.querySelector('.source-tag').textContent,'本地 PDF');
  assert.equal(restored.querySelector('.file-origin').textContent,'Orna Cloud');
  assert.equal(restored.querySelector('.pdf-cloud-icon').dataset.status,'stored');
});


test('fresh library guides enrollment through the popup in every locale',()=>{
  const d=doc();
  for(const [locale,title] of [['zh-CN','暂无阅读记录'],['en','No reading records yet'],['zh-TW','暫無閱讀記錄'],['ja','読書記録はまだありません']]){
    setLocale(locale);
    try{
      let opened=0;
      const onGuide=()=>opened++;
      const empty=createRecordEmptyState(d,{hasRecords:false,onGuide});
      assert.equal(empty.querySelector('.empty-state-title').textContent,title);
      const guide=empty.querySelector('button');
      assert.equal(guide.type,'button');
      assert.ok(guide.querySelector('svg[aria-hidden=true]'));
      guide.click();
      assert.equal(opened,1);
      assert.match(empty.querySelector('.empty-state-description').textContent,/Orna/);
      assert.equal(empty.querySelector('svg').getAttribute('aria-hidden'),'true');
      const filtered=createRecordEmptyState(d,{hasRecords:true,onGuide});
      assert.equal(filtered.querySelector('button'),null);
      assert.equal(filtered.querySelector('.empty-state-description'),null);
      assert.ok(filtered.textContent);
    }finally{setLocale('zh-CN');}
  }
});

test('new PDF displays its starting page and parsed total without creating a reading observation',()=>{
  const fresh={...book,progress:undefined,pdfMetadata:{url:book.url,pageCount:616}};
  const meta=createRecordMetadata(doc(),fresh,{state:'rendering'});
  assert.equal(meta.querySelector('.pdf-reading-progress').textContent,'第 1 / 616 页');
  assert.equal(meta.querySelector('[role=progressbar]').getAttribute('aria-valuenow'),'0');
  assert.equal(pdfPageLabel(fresh),'第 1 / 616 页');
  assert.equal(pdfPageLabel({...fresh,pdfMetadata:undefined}),'第 1 页');
  assert.equal(pdfPageLabel({...fresh,url:'https://example.org/replaced.pdf'}),'第 1 页');
  assert.equal(fresh.progress,undefined);
});
