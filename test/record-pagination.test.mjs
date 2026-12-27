import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { paginateRecords, PAGE_SIZE, renderPagination } from '../src/record-pagination.mjs';
import { filterReadingRecords } from '../src/reading-status.mjs';

const records = Array.from({length:23},(_,i)=>({
  id:String(i), title:'Article '+i, url:'https://example.org/'+i, tracked:true, kind:'web', type:'online',
  shelfId:i%2?'ai':'work', lastOpenedAt:i, readSeconds:i%2?300:0
}));
test('pagination globally sorts across categories before slicing and never mutates records',()=>{
  const first=paginateRecords(records,1);
  assert.equal(PAGE_SIZE,10);
  assert.equal(first.total,23);
  assert.equal(first.totalPages,3);
  assert.deepEqual(first.items.map(b=>b.id),['22','21','20','19','18','17','16','15','14','13']);
  assert.deepEqual(paginateRecords(records,2).items.map(b=>b.id),['12','11','10','9','8','7','6','5','4','3']);
  assert.deepEqual(paginateRecords(records,3).items.map(b=>b.id),['2','1','0']);
  assert.equal(records[0].id,'0');
});
test('filters precede pagination; page is clamped on deletion, empty and invalid values',()=>{
  const filtered=filterReadingRecords(records,{category:'ai',readingView:'reading'});
  assert.equal(paginateRecords(filtered,2).items.length,1);
  assert.equal(paginateRecords(filtered.slice(0,10),2).page,1);
  assert.deepEqual(paginateRecords([],99),{items:[],total:0,totalPages:1,page:1,start:0,end:0});
  assert.equal(paginateRecords(records,NaN).page,1);
});
test('pagination controls expose range, current page and navigation',()=>{
  const doc=new JSDOM('<nav></nav>').window.document;
  const root=doc.querySelector('nav');
  let next;
  renderPagination(root,paginateRecords(records,2),p=>next=p);
  assert.match(root.textContent,/11.*20.*23/);
  assert.equal(root.querySelector('[aria-current="page"]').textContent,'2');
  root.querySelector('[data-page="3"]').click();
  assert.equal(next,3);
  renderPagination(root,paginateRecords(records,1),()=>{});
  assert.equal(root.querySelector('[data-page-action="prev"]').disabled,true);
  renderPagination(root,paginateRecords([],1),()=>{});
  assert.equal(root.hidden,true);
});

test('view all can rank recent reading ahead of newer untouched enrollments',()=>{
  const list=[{id:'new',lastOpenedAt:200},{id:'reading',lastOpenedAt:100,position:300}];
  assert.equal(paginateRecords(list,1,10,book=>book.position||0).items[0].id,'reading');
  assert.equal(paginateRecords(list).items[0].id,'new');
});
