import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {pdfStorageUiChanged,updatePdfCloudIcons,recordListDataChanged,createRecordUrlGroup} from '../src/pdf-storage-ui.mjs';
const book={id:'book',tracked:true,type:'local',kind:'pdf',title:'PDF',url:'file:///book.pdf'};
test('background timestamp and retry bookkeeping do not invalidate the record list',()=>{
  const state={scope:'account',enabled:true,localEnabled:true,records:{book:{status:'stored',title:'PDF',checkedAt:1}}};
  assert.equal(pdfStorageUiChanged({oldValue:state,newValue:{...state,records:{book:{...state.records.book,checkedAt:2}}}}),false);
  assert.equal(pdfStorageUiChanged({oldValue:state,newValue:{...state,records:{book:{status:'error',title:'PDF'}}}}),true);
  assert.equal(pdfStorageUiChanged({oldValue:state,newValue:{...state,scope:'other'}}),true);
  assert.equal(recordListDataChanged({oldValue:[{id:'reading',name:'Unsorted'}],newValue:[{id:'reading',name:'Unsorted'}]}),false);
});
test('cloud-only changes replace only the changed icon, not its cover, row or path',()=>{
  const {document}=new JSDOM('').window;
  const row=document.createElement('article');row.dataset.recordId=book.id;
  const cover=document.createElement('img');cover.src='blob:cover';
  const group=createRecordUrlGroup(document,book);row.append(cover,group);document.body.append(row);
  const path=group.lastElementChild,old=group.firstElementChild;
  updatePdfCloudIcons(document,[book],{book:{status:'stored',title:'PDF'}},{});
  assert.equal(row.firstElementChild,cover);assert.equal(group.lastElementChild,path);
  assert.notEqual(group.firstElementChild,old);assert.equal(group.firstElementChild.dataset.status,'stored');
  const stored=group.firstElementChild;
  updatePdfCloudIcons(document,[book],{book:{status:'stored',title:'PDF',checkedAt:2}},{book:{status:'stored',title:'PDF',checkedAt:1}});
  assert.equal(group.firstElementChild,stored);
});

test('local permission denial is distinguishable from an unchecked PDF',()=>{
  const {document}=new JSDOM('').window;
  const group=createRecordUrlGroup(document,book,{status:'missing',title:book.title,reason:'local_file_permission_required'});
  assert.equal(group.firstElementChild.dataset.status,'missing');
  assert.match(group.firstElementChild.title,/允许访问文件网址/);
});

test('PDF quota changes update the error tooltip without replacing the record',()=>{
 const {document}=new JSDOM('').window;
 const before={status:'error',title:'PDF',reason:'transfer_failed'};
 const after={...before,reason:'storage_quota_exceeded'};
 const group=createRecordUrlGroup(document,book,after);
 assert.match(group.firstElementChild.title,/空间/);
 assert.equal(pdfStorageUiChanged({oldValue:{records:{book:before}},newValue:{records:{book:after}}}),true);
});
