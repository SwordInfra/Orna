import test from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory,IDBKeyRange} from 'fake-indexeddb';
import {openLibraryDatabase,createIndexedLibrary} from '../src/indexeddb-library.mjs';
import {filterReadingRecords,readingStatusCounts} from '../src/reading-status.mjs';
import {paginateRecords} from '../src/record-pagination.mjs';

const book=(id,extra={})=>({id,title:'Record '+id,url:'https://example.invalid/'+id+'.pdf',
  tracked:true,kind:'pdf',type:'online',shelfId:'reading',lastOpenedAt:1,firstOpenedAt:1,...extra});
async function fixture(){
  const factory=new IDBFactory(),db=await openLibraryDatabase({factory});
  let active='guest',epoch=0;
  const lease=owner=>{const current=epoch;return {owner,assertActive:async()=>{
    if(active!==owner||current!==epoch)throw Error('Account library scope changed');
  }};};
  const library=()=>createIndexedLibrary(db,lease(active),{keyRange:IDBKeyRange});
  return {factory,db,library:library(),switchTo(owner){active=owner;epoch++;return library();}};
}
test('single authoritative record, metadata and revision are committed together',async()=>{
  const {db,library}=await fixture();try{
    const a=book('a'),b=book('b',{readSeconds:400});
    assert.equal(await library.revision(),0);
    const committed=await library.mutate({puts:[a,b],metadata:{shelves:[{id:'reading',name:'Reading'}],ornaCloudProgressV1:{cursor:2}}});
    assert.equal(committed.revision,1);
    assert.deepEqual(await library.get('a'),a);
    assert.deepEqual(await library.getMany(['b','missing','a']),[b,a]);
    assert.deepEqual(await library.getMetadata(['ornaCloudProgressV1','shelves','coverStatuses']),{ornaCloudProgressV1:{cursor:2},shelves:[{id:'reading',name:'Reading'}]});
    const page=await library.query({categories:['reading']});
    assert.equal(page.revision,1);assert.equal(page.total,2);
    assert.deepEqual(page.readingCounts,{all:2,unread:1,reading:1,finished:0});
    assert.deepEqual(page.categoryCounts,{reading:2});
    const unchanged=await library.mutate({puts:[a],metadata:{ornaCloudProgressV1:{cursor:2}}});
    assert.equal(unchanged.revision,1);assert.equal(unchanged.changed,false);
    await library.mutate({puts:[{...a,progress:{page:7}}],expectedRevision:1});
    assert.equal(await library.revision(),2);
    await assert.rejects(library.mutate({deletes:['a'],expectedRevision:1}),/revision/i);
    assert.ok(await library.get('a'));
    await library.mutate({deletes:['a'],removeMetadata:['ornaCloudProgressV1']});
    assert.equal(await library.get('a'),undefined);
    assert.deepEqual(await library.getMetadata(['ornaCloudProgressV1']),{});
    assert.deepEqual((await library.query()).readingCounts,{all:1,unread:0,reading:1,finished:0});
  }finally{db.close();}
});
test('all filter combinations and locale-sensitive tied pagination match current domain semantics',async()=>{
  const {db,library}=await fixture();try{
    const ids=['a','A','ä','b','B','Z','z','10','2','é','e','_a','-a','α','中'];
    const books=Array.from({length:120},(_,i)=>book(ids[i%ids.length]+'-'+i,{
      title:i%7===0?'Needle '+i:'Record '+i,kind:i%3===0?'web':'pdf',type:i%3===1?'local':'online',
      shelfId:i%2?'reading':'work',readSeconds:i%4===0?400:10,
      ...(i%5===0?{readingStatus:'finished'}:{}),tracked:i%13!==0,
      lastOpenedAt:Math.floor(i/60),firstOpenedAt:1}));
    await library.mutate({puts:books});
    for(const category of ['all','reading','work'])for(const readingView of ['all','unread','reading','finished'])for(const source of ['all','web','local','online']){
      const filters={category,readingView,source};
      for(const page of [1,2,99]){
        const actual=await library.query({...filters,page,pageSize:5,categories:['reading','work','missing']});
        const expected=paginateRecords(filterReadingRecords(books,filters),page,5);
        for(const key of Object.keys(expected))assert.deepEqual(actual[key],expected[key],JSON.stringify({filters,page,key}));
        assert.deepEqual(actual.readingCounts,readingStatusCounts(books));
        assert.equal(actual.categoryCounts.reading,books.filter(b=>b.tracked&&b.shelfId==='reading').length);
      }
    }
    const found=await library.query({search:'NEEDLE',page:2,pageSize:4});
    assert.deepEqual(found.items,paginateRecords(filterReadingRecords(books,{search:'NEEDLE'}),2,4).items);
  }finally{db.close();}
});
test('scope, failed transactions, duplicate and invalid patches cannot corrupt state',async()=>{
  const {db,library,switchTo}=await fixture();try{
    const original=book('same');await library.mutate({puts:[original],metadata:{shelves:[]}});
    await assert.rejects(library.mutate({puts:[{...original,readingStatus:'finished'}],metadata:{ornaCloudLibraryV1:{invalid:()=>{}}}}),{name:'DataCloneError'});
    assert.deepEqual(await library.get('same'),original);
    assert.equal(await library.revision(),1);
    assert.equal((await library.query()).readingCounts.finished,0);
    await assert.rejects(library.mutate({puts:[original,original]}),/duplicate/i);
    await assert.rejects(library.mutate({puts:[original],deletes:['same']}),/duplicate/i);
    await assert.rejects(library.mutate({metadata:{swordlabAccountCredential:'bad'}}),/metadata/i);
    const a=switchTo('account:A');
    await assert.rejects(library.query(),/scope/i);
    await assert.rejects(library.mutate({deletes:['same']}),/scope/i);
    await a.mutate({puts:[book('same',{title:'A private'})],metadata:{shelves:[{id:'private'}]}});
    assert.equal((await a.get('same')).title,'A private');
    const b=switchTo('account:B');
    assert.equal(await b.get('same'),undefined);assert.equal((await b.query()).total,0);
    assert.deepEqual(await b.getMetadata(['shelves']),{});
    const guest=switchTo('guest');assert.deepEqual(await guest.get('same'),original);
  }finally{db.close();}
});
test('concurrent transactions preserve counters, revisions and restart state',async()=>{
  const {db,library,factory}=await fixture();
  const books=Array.from({length:1000},(_,i)=>book('r'+i,{lastOpenedAt:i,readSeconds:i%2?500:0}));
  await library.mutate({puts:books});
  await Promise.all(Array.from({length:25},(_,i)=>library.mutate({puts:[{...books[i],readingStatus:'finished',shelfId:'work'}]})));
  const result=await library.query({category:'work',readingView:'finished',page:2,pageSize:10,categories:['work','reading']});
  assert.equal(result.total,25);assert.equal(result.revision,26);assert.equal(result.categoryCounts.work,25);
  assert.deepEqual(result.items.map(b=>b.id),['r14','r13','r12','r11','r10','r9','r8','r7','r6','r5']);
  db.close();
  const reopened=await openLibraryDatabase({factory});
  try{
    const reader=createIndexedLibrary(reopened,{owner:'guest',assertActive:async()=>{}},{keyRange:IDBKeyRange});
    assert.equal(await reader.revision(),26);assert.equal((await reader.query()).total,1000);
    assert.deepEqual((await reader.query()).readingCounts,{all:1000,unread:487,reading:488,finished:25});
  }finally{reopened.close();}
});

test('a failure after record write rolls back record, counts, metadata and revision',async()=>{
  const {db,library}=await fixture();try{
    const a=book('a');await library.mutate({puts:[a],metadata:{shelves:[]}});
    // Inject a failure in the actual transaction after the record put.
    const transaction=db.transaction.bind(db);
    let injected=false;
    db.transaction=(names,mode)=>{
      const tx=transaction(names,mode);
      if(mode==='readwrite'){
        const objectStore=tx.objectStore.bind(tx);
        tx.objectStore=name=>{
          const store=objectStore(name);
          if(name==='metadata')store.put=()=>{injected=true;throw new DOMException('Injected quota failure','QuotaExceededError');};
          return store;
        };
      }
      return tx;
    };
    await assert.rejects(library.mutate({puts:[{...a,readingStatus:'finished'}],metadata:{shelves:[{id:'new'}]}}),{name:'QuotaExceededError'});
    assert.equal(injected,true);
    db.transaction=transaction;
    assert.deepEqual(await library.get('a'),a);
    assert.deepEqual(await library.getMetadata(['shelves']),{shelves:[]});
    assert.equal(await library.revision(),1);
    assert.deepEqual((await library.query()).readingCounts,{all:1,unread:1,reading:0,finished:0});
  }finally{db.close();}
});
test('progress-only changes do not rewrite summary counts or membership ordinal',async()=>{
  const {db,library}=await fixture();try{
    const a=book('a');await library.mutate({puts:[a]});
    const writes=[],transaction=db.transaction.bind(db);
    db.transaction=(names,mode)=>{
      const tx=transaction(names,mode);
      if(mode==='readwrite'){
        const objectStore=tx.objectStore.bind(tx);
        tx.objectStore=name=>{
          const store=objectStore(name),put=store.put.bind(store);
          store.put=(value,key)=>{writes.push([name,key]);return key===undefined?put(value):put(value,key);};
          return store;
        };
      }
      return tx;
    };
    await library.mutate({puts:[{...a,progress:{page:1}}]});
    assert.deepEqual(writes,[['records',undefined],['state',['guest','revision']]]);
    writes.length=0;
    await library.mutate({puts:[{...a,progress:{page:2}}]});
    assert.deepEqual(writes,[['records',undefined],['state',['guest','counts']],['state',['guest','revision']]]);
    writes.length=0;
    await library.mutate({puts:[{...a,progress:{page:5},readSeconds:30}]});
    assert.deepEqual(writes,[['records',undefined],['state',['guest','revision']]]);
    assert.deepEqual((await library.query()).readingCounts,{all:1,unread:0,reading:1,finished:0});
  }finally{db.close();}
});
