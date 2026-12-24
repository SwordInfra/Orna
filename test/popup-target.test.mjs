import test from 'node:test';
import assert from 'node:assert/strict';
import {createRecordStore,identity} from '../src/record-store.mjs';
import {findTrackedRecord} from '../src/core.mjs';
import * as popup from '../src/popup-add.mjs';

function library(books) {
  const reads=[];
  const data={bookIndex:books.map(identity),shelves:[{id:'reading'}]};
  for(const book of books)data['book:'+book.id]=book;
  const store=createRecordStore({findTracked:async url=>{
    const book=findTrackedRecord(books,url);
    if(book)reads.push('book:'+book.id);
    return book;
  },get:async keys=>{
    keys=[keys].flat();
    reads.push(...keys);
    return Object.fromEntries(keys.map(k=>[k,data[k]]));
  }});
  return {store,reads};
}
const pdf={id:'pdf',url:'https://example.org/book.pdf',tracked:true,kind:'pdf',title:'Book',shelfId:'s'};
const web={...pdf,id:'web',url:'https://example.org/article#part',kind:'web'};

test('opening Add for a new PDF reads no full book or cover metadata even at 10k',async()=>{
  const {store,reads}=library(Array.from({length:10000},(_,i)=>({...pdf,id:String(i),url:pdf.url+'?n='+i})));
  const state=await popup.readAddTarget(store,{url:pdf.url});
  assert.equal(state.existing,undefined);
  assert.deepEqual(state.shelves,[{id:'reading'}]);
  assert.deepEqual(reads.sort(),['shelves']);
});

test('Add reads only the matched record, preserving PDF anchors, web fragments and Reader identity',async()=>{
  const hidden={...pdf,id:'not-enrolled',tracked:false};
  for(const [target,expected] of [
    [{url:pdf.url+'#page=16'},pdf],[{url:web.url},web],[{url:web.url+'2'},undefined],
    [{reader:true,bookId:pdf.id},pdf],[{reader:true,bookId:hidden.id},undefined],
    [{reader:true,url:pdf.url},undefined]
  ]){
    const {store,reads}=library([hidden,web,pdf]);
    const state=await popup.readAddTarget(store,target);
    assert.deepEqual(state.existing,expected);
    assert.deepEqual(reads.filter(k=>k.startsWith('book:')),expected||target.bookId?['book:'+(expected?.id||target.bookId)]:[]);
  }
});

test('an indexed record removed or replaced during lookup cannot mark the wrong page saved',async()=>{
  for(const book of [undefined,{...pdf,tracked:false},{...pdf,url:'https://example.org/new.pdf'}]){
    const {store}=library([pdf]);
    store.findTracked=async()=>book;
    assert.equal((await popup.readAddTarget(store,{url:pdf.url})).existing,undefined);
  }
});

test('local save notifications reuse the committed result and external changes still refresh Add', ()=>{
  const shelves=[{id:'s'}];
  const model={url:pdf.url,shelves,existing:pdf};
  const own={shelves:{newValue:structuredClone(shelves)},
    'book:pdf':{newValue:structuredClone(pdf)}};
  assert.equal(popup.addNeedsRefresh(own,model),false);
  assert.equal(popup.addNeedsRefresh({'book:pdf':{newValue:{...pdf,kind:'web'}}},model),true);
  assert.equal(popup.addNeedsRefresh({'book:web':{newValue:web}},model),false);
  assert.equal(popup.addNeedsRefresh({coverStatuses:{newValue:{web:{state:'ready'}}}},model),false);
  assert.equal(popup.addNeedsRefresh({'book:pdf':{newValue:{...pdf,progress:{page:2}}}},model),false);
  for(const changes of [{libraryReset:true},{bookIndex:{newValue:[]}},{shelves:{newValue:[]}},
    {'book:pdf':{newValue:{...pdf,title:'Edited'}}},{'book:pdf':{oldValue:pdf}}])
    assert.equal(popup.addNeedsRefresh(changes,model),true);
});

test('Add uses a point lookup even for pasted links and never asks for bookIndex',async()=>{
  const lookups=[];
  const store=createRecordStore({
    get:async keys=>{
      assert.deepEqual([keys].flat(),['shelves']);
      return {shelves:[{id:'reading'}]};
    },
    findTracked:async url=>{lookups.push(url);return url===web.url?web:undefined;}
  });
  const state=await popup.readAddTarget(store,{url:web.url});
  assert.deepEqual(state,{existing:web,shelves:[{id:'reading'}]});
  assert.deepEqual(lookups,[web.url]);
  assert.equal(popup.addNeedsRefresh({'book:pdf':{newValue:pdf}},{url:pdf.url,existing:undefined,shelves:[]}),true);
  assert.equal(popup.addNeedsRefresh({'book:pdf':{newValue:pdf}},{url:pdf.url,existing:pdf,shelves:[]}),false);
});
