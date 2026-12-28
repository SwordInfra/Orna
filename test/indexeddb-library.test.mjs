import test from 'node:test';
import assert from 'node:assert/strict';
import {IDBFactory,IDBKeyRange} from 'fake-indexeddb';
import {openLibraryDatabase,createIndexedLibrary} from '../src/indexeddb-library.mjs';
import {filterReadingRecords,readingStatusCounts} from '../src/reading-status.mjs';
import {findTrackedRecord} from '../src/core.mjs';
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
    injected=false;
    await assert.rejects(library.enroll(book('b').url,()=>({book:book('b'),shelves:[{id:'new'}]})),{name:'QuotaExceededError'});
    assert.equal(injected,true);
    db.transaction=transaction;
    assert.equal(await library.get('b'),undefined);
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
    const markers=[['state',['guest','revision']],['state',['guest','bookRewrite']]];
    await library.mutate({puts:[{...a,progress:{page:1}}]});
    assert.deepEqual(writes,[['records',undefined],...markers]);
    writes.length=0;
    await library.mutate({puts:[{...a,progress:{page:2}}]});
    assert.deepEqual(writes,[['records',undefined],['state',['guest','search','reading',0]],['state',['guest','counts']],['state',['guest','catalogCheckpoint']],...markers]);
    writes.length=0;
    await library.mutate({puts:[{...a,progress:{page:5},readSeconds:30}]});
    assert.deepEqual(writes,[['records',undefined],...markers]);
    writes.length=0;
    const read={...a,progress:{page:5},readSeconds:30,lastReadAt:25};
    await library.mutate({puts:[read]});
    assert.deepEqual(writes,[['records',undefined],['state',['guest','catalogCheckpoint']],...markers]);
    writes.length=0;
    const advanced={...read,progress:{page:7,operationAt:100}};
    await library.mutate({puts:[advanced]});
    assert.deepEqual(writes,[['records',undefined],...markers]);
    writes.length=0;
    // Opening changes the search order without creating another reading event.
    await library.mutate({puts:[{...advanced,lastOpenedAt:99}]});
    assert.deepEqual(writes,[['records',undefined],['state',['guest','search','reading',0]],...markers]);
    assert.deepEqual((await library.query()).readingCounts,{all:1,unread:0,reading:1,finished:0});
  }finally{db.close();}
});

test('v1 records gain searchable URLs without rewriting accounts or revisions',async()=>{
  const factory=new IDBFactory();
  const path='/api/orna/v1/pdf/'+'a'.repeat(43)+'/content';
  const old=book('legacy');
  delete old.kind;
  // Existing v1 row layout, before either address index existed.
  await new Promise((resolve,reject)=>{
    const r=factory.open('orna-library',1);
    r.onupgradeneeded=()=>{
      const db=r.result,records=db.createObjectStore('records',{keyPath:['owner','id']});
      records.createIndex('membership',['owner','ordinal']);
      const state=db.createObjectStore('state');
      db.createObjectStore('metadata',{keyPath:['owner','key']});
      for(const owner of ['guest','account:A']){
        records.add({owner,id:old.id,ordinal:0,trackedKey:1,source:'online',status:'unread',
          category:'reading',recent:-1,first:-1,book:{...old,title:owner}});
        state.put(7,[owner,'revision']);
      }
    };
    r.onerror=()=>reject(r.error);
    r.onsuccess=()=>{r.result.close();resolve();};
  });
  const db=await openLibraryDatabase({factory});
  try{
    assert.equal(db.version,3);
    assert.equal(db.transaction('records').objectStore('records').indexNames.contains('readerAddress'),false);
    for(const owner of ['guest','account:A']){
      const library=createIndexedLibrary(db,{owner,assertActive:async()=>{}},{keyRange:IDBKeyRange});
      const expected={...old,title:owner};
      assert.deepEqual(await library.findTracked(old.url+'#page=9'),expected);
      assert.equal(await library.findTracked('https://swordlab.dev'+path+'?ticket=test'),undefined);
      assert.equal(await library.revision(),7);
      assert.deepEqual(await library.list(),[expected]);
      assert.deepEqual((await library.query({search:owner})).items,[expected]);
    }
  }finally{db.close();}
});

test('indexed address lookup follows tracked URL matching, web precedence and membership order',async()=>{
  const {db,library,switchTo}=await fixture();try{
    const url='https://example.test/report',local='file:///tmp/local.pdf';
    const books=[book('ignored',{url,tracked:false}),book('z',{url}),book('a',{url}),
      book('web',{kind:'web',url:url+'#section'}),book('l',{url:local,type:'local'})];
    await library.mutate({puts:books});
    for(const raw of [url,url+'#page=2',url+'#section',local+'#page=1','chrome://settings',null])
      assert.deepEqual(await library.findTracked(raw),findTrackedRecord(books,raw));
    await library.mutate({orderIds:books.map(b=>b.id).reverse()});
    assert.equal((await library.findTracked(url)).id,'a');
    await library.mutate({puts:[{...books[2],url:local,type:'local'}],deletes:['z']});
    assert.equal(await library.findTracked(url),undefined);
    const other=switchTo('account:B');
    assert.equal(await other.findTracked(local),undefined);
    await assert.rejects(library.findTracked(local),/scope/);
    await assert.rejects(library.enroll(local,()=>assert.fail()),/scope/);
  }finally{db.close();}
});

test('concurrent enrollment commits one record, and category moves preserve order and summary counts',async()=>{
  const {db,library}=await fixture();try{
    const first=book('first'),a=book('a',{progress:{page:12}});
    const shelves=[{id:'reading',name:'Reading'}];
    await library.mutate({puts:[first],metadata:{shelves}});
    const [insert,duplicate]=await Promise.all([a,book('b',{url:a.url})].map(candidate=>
      library.enroll(a.url,(previous,current)=>{
        assert.deepEqual(current,shelves);
        return {book:previous??candidate};
      })));
    assert.deepEqual(insert,{changed:true,revision:2,previous:undefined,book:a});
    assert.deepEqual(duplicate,{changed:false,revision:2,previous:a,book:a});
    const moved={...a,shelfId:'work'},next=[...shelves,{id:'work',name:'Work'}];
    const result=await library.enroll(a.url,()=>({book:moved,shelves:next}));
    assert.deepEqual(result,{changed:true,revision:3,previous:a,book:moved,previousShelves:shelves,shelves:next});
    assert.deepEqual(await library.getMetadata(['shelves']),{shelves:next});
    assert.deepEqual(await library.list(),[first,moved]);
    const page=await library.query({categories:['reading','work']});
    assert.deepEqual(page.categoryCounts,{reading:1,work:1});
    assert.equal(page.total,2);
    await library.mutate({puts:[book('last')]});
    assert.deepEqual(await library.list(),[first,moved,book('last')]);
  }finally{db.close();}
});

test('enrollment rejects unrelated identities, duplicate primary keys and asynchronous preparation',async()=>{
  const {db,library}=await fixture();try{
    const a=book('a'),b=book('b');
    await library.mutate({puts:[a]});
    await assert.rejects(library.enroll(a.url,previous=>({book:{...previous,id:'other'}})));
    await assert.rejects(library.enroll(a.url,previous=>({book:{...previous,kind:'web'}})));
    await assert.rejects(library.enroll(b.url,()=>({book:{...b,id:a.id}})));
    await assert.rejects(library.enroll(b.url,()=>({book:a})));
    await assert.rejects(library.enroll(b.url,async()=>({book:b})));
    assert.deepEqual(await library.list(),[a]);
    assert.equal(await library.revision(),1);
  }finally{db.close();}
});

test('lookup and enrollment use bounded address probes and a single write transaction, no membership scan',async()=>{
  const {db,library}=await fixture();try{
    const books=Array.from({length:200},(_,i)=>book('record-'+i));
    await library.mutate({puts:books});
    const transaction=db.transaction.bind(db),transactions=[],hits=[];
    let probes=0,writes=0;
    db.transaction=(names,mode)=>{
      transactions.push(mode);
      const tx=transaction(names,mode),objectStore=tx.objectStore.bind(tx);
      tx.objectStore=name=>{
        const store=objectStore(name);
        if(name!=='records')return store;
        const index=store.index.bind(store);
        store.index=key=>{
          assert.notEqual(key,'membership');
          const idx=index(key),get=idx.get.bind(idx);
          idx.get=range=>{
            probes++;
            const request=get(range);
            request.addEventListener('success',()=>{if(request.result)hits.push(request.result.id);});
            return request;
          };
          idx.openCursor=idx.getAll=()=>assert.fail('full index read');
          return idx;
        };
        store.get=store.getAll=store.openCursor=()=>assert.fail('unexpected record read');
        for(const method of ['put','add']){
          const write=store[method].bind(store);
          store[method]=value=>{writes++;return write(value);};
        }
        return store;
      };
      return tx;
    };
    const next=book('next');
    assert.deepEqual(await library.findTracked(books[150].url),books[150]);
    await library.enroll(next.url,()=>({book:next,shelves:[{id:'reading'}]}));
    assert.deepEqual(transactions,['readonly','readwrite']);
    assert.deepEqual(hits,[books[150].id]);
    assert.ok(probes<=6);assert.equal(writes,1);
  }finally{db.close();}
});

test('editing a query reuses compact blocks only in the same revision and filter',async()=>{
  const {db,library}=await fixture();
  try{
    const books=Array.from({length:530},(_,i)=>book(String(i),{
      title:'文档 '+i,readingStatus:i%2?'reading':'finished',lastOpenedAt:i%13,firstOpenedAt:i%7
    }));
    await library.mutate({puts:books});
    let scans=0;
    const transaction=db.transaction.bind(db);
    db.transaction=(...args)=>{
      const tx=transaction(...args),state=tx.objectStore('state'),all=state.getAll.bind(state);
      state.getAll=(...params)=>{scans++;return all(...params);};
      return tx;
    };
    for(const search of ['文档 0','文档','文档 2','文档','EXAMPLE','example.invalid','文档 1']){
      const page=await library.query({search,page:2});
      const expected=paginateRecords(filterReadingRecords(books,{search}),2);
      assert.deepEqual(page.items,expected.items);
      assert.equal(page.total,expected.total);
    }
    assert.equal(scans,1);
    assert.equal((await library.query({search:'文档',readingView:'finished'})).total,265);
    assert.equal(scans,2);
    await library.mutate({puts:[{...books[0],title:'Changed'}]});
    assert.equal((await library.query({search:'Changed',readingView:'finished'})).total,1);
    assert.equal(scans,3);
    await library.query({});
    await library.query({search:'Changed',readingView:'finished'});
    assert.equal(scans,4,'clearing the search releases the blocks');
  }finally{db.close();}
});

test('selective substring search reads only hits and keeps order across block changes',async()=>{
  const {db,library,switchTo}=await fixture();
  try{
    const books=Array.from({length:520},(_,i)=>book(String(i),{readingStatus:'finished'}));
    books[0].title='中文 Needle';
    books[260].title='NEEDLE';
    books[519].title='needle';
    books[518].title='quoted "a" \\test';
    await library.mutate({puts:books});
    const transaction=db.transaction.bind(db);
    let rows=0;
    db.transaction=(...args)=>{
      const tx=transaction(...args),store=tx.objectStore('records'),index=store.index.bind(store),get=store.get.bind(store);
      store.get=key=>{rows++;return get(key);};
      store.index=name=>{
        const idx=index(name),all=idx.getAll.bind(idx);
        idx.getAll=(...params)=>{
          const r=all(...params);r.addEventListener('success',()=>rows+=r.result.length);return r;
        };
        return idx;
      };
      return tx;
    };
    const search=search=>library.query({readingView:'finished',search});
    assert.deepEqual((await search('Needle')).items,[books[0],books[260],books[519]]);
    assert.equal(rows,3);
    assert.deepEqual((await search('中文 needle https')).items,[books[0]]);
    assert.deepEqual((await search('"a" \\test')).items,[books[518]]);
    rows=0;
    assert.equal((await search('example.invalid')).total,520);
    assert.equal(rows,10,'a broad search only fetches visible books');
    await library.mutate({puts:[{...books[500],lastOpenedAt:1000,readingStatus:'reading'}]});
    assert.equal((await search('example.invalid')).total,519);
    const reading=await library.query({search:'example.invalid',readingView:'reading'});
    assert.deepEqual(reading.items.map(b=>b.id),['500']);
    await library.mutate({deletes:['0'],puts:[{...books[260],tracked:false}],orderIds:books.slice(1).reverse().map(b=>b.id)});
    assert.deepEqual((await search('needle')).items,[books[519]]);
    await library.mutate({puts:[{...books[519],title:'changed',url:'https://example.invalid/moved'}]});
    assert.equal((await search('needle')).total,0);
    assert.equal((await search('moved')).total,1);
    assert.equal((await switchTo('account:B').query({search:'moved'})).total,0);
  }finally{db.close();}
});

test('v2 upgrade covers every ordinal batch and preserves other owners, gaps and revisions',async()=>{
  const factory=new IDBFactory();
  await new Promise((resolve,reject)=>{
    const request=factory.open('orna-library',2);
    request.onupgradeneeded=()=>{
      const db=request.result;
      const records=db.createObjectStore('records',{keyPath:['owner','id']});
      records.createIndex('membership',['owner','ordinal']);
      records.createIndex('address',['owner','trackedKey','source','book.url','ordinal']);
      const state=db.createObjectStore('state');
      db.createObjectStore('metadata',{keyPath:['owner','key']});
      for(const owner of ['A','B']){
        state.put(7,[owner,'revision']);
        for(let i=0;i<517;i++){
          const b=book(String(i),{tracked:i!==2,title:owner+' document '+i});
          records.add({owner,id:b.id,ordinal:i+5,trackedKey:Number(b.tracked),source:'online',
            status:'unread',category:'reading',recent:-1,first:-1,book:b});
        }
      }
    };
    request.onerror=()=>reject(request.error);
    request.onsuccess=()=>{request.result.close();resolve();};
  });
  const db=await openLibraryDatabase({factory,keyRange:IDBKeyRange});
  try{
    for(const owner of ['A','B']){
      const library=createIndexedLibrary(db,{owner,assertActive:async()=>{}},{keyRange:IDBKeyRange});
      assert.equal(await library.revision(),7);
      assert.equal((await library.query({search:owner+' document'})).total,516);
      assert.equal((await library.query({search:'document 2 https'})).total,0);
      assert.equal((await library.query({search:'document 516'})).items[0].title,owner+' document 516');
    }
  }finally{db.close();}
});
