// Local synthetic run. BENCH_RECORDS=100,500 node scripts/benchmark-library-sync.mjs
// BENCH_OPEN_VIEW=1 measures a restore with an open reader in a separate run.
// Count storage calls and the IDB work behind them separately.
import assert from 'node:assert/strict';
import {IDBFactory,IDBKeyRange,IDBIndex,IDBObjectStore} from 'fake-indexeddb';
import {integers} from './benchmark-report.mjs';
import {openLibraryDatabase} from '../src/indexeddb-library.mjs';
import {openApplicationLibrary} from '../src/application-library.mjs';
import {openRoutedAccountLibrary} from '../src/indexeddb-routing.mjs';
import {LIBRARY_LAYOUT_KEY} from '../src/account-library-storage.mjs';
import {ACCOUNT_KEY,ACCOUNT_EPOCH_KEY} from '../src/account-client.mjs';
import {createRecordStore,createLibrarySnapshotReader,recordChanges,BOOK_INDEX,BOOK_PREFIX} from '../src/record-store.mjs';
import {createCloudLibrary,libraryKey,LIBRARY_KEY,stampRecordFields} from '../src/cloud-library.mjs';
import {createCloudPdfMetadata} from '../src/cloud-pdf-metadata.mjs';

const userId='bench',mode='orna_cloud',scope='local-test-only';
const openView=process.env.BENCH_OPEN_VIEW==='1';
const sizes=integers(process.env.BENCH_RECORDS||'100,500,1000,5000',{min:1,max:5000});
// Measure actual request sizes, including reads issued internally by a write.
// Scope the hooks to one phase so setup and result checks stay outside it.
function monitorStorage(stats){
  const index=IDBIndex.prototype,store=IDBObjectStore.prototype;
  const {getAll}=index,{put,add,get,getAll:getMany}=store;
  const count=value=>Object.keys(value?.known??{}).length;
  index.getAll=function(...args){
    const request=getAll.apply(this,args);
    if(this.name==='membership'){
      stats.membershipReads++;
      if(args[0]?.lower?.length===1)stats.fullMembershipReads++;
      request.addEventListener('success',()=>{stats.membershipRows+=request.result.length;});
    }
    return request;
  };
  const read=method=>function(query){
    const request=method.apply(this,arguments);
    if(this.name==='records'&&method===get)stats.recordGets++;
    const key=query?.lower??query;
    const pages=this.name==='state'&&key?.[1]==='catalogPage';
    const catalog=this.name==='metadata'&&key?.[1]===LIBRARY_KEY;
    if(pages||catalog){
      if(pages)stats.pageReads++;
      else stats.idbCatalogReads++;
      request.addEventListener('success',()=>{
        const rows=method===get?[request.result]:request.result;
        for(const row of rows){
          if(pages)stats.pageRowsRead+=count(row);
          else stats.knownRowsRead+=count(row?.value);
        }
      });
    }
    return request;
  };
  const record=method=>function(value,key){
    if(this.name==='metadata'&&value.key===LIBRARY_KEY){
      stats.catalogWrites++;
      stats.knownRowsWritten+=count(value.value);
    }
    if(this.name==='state'&&key?.[1]==='catalogPage')stats.pageRowsWritten+=count(value);
    return method.apply(this,arguments);
  };
  store.get=read(get);
  store.getAll=read(getMany);
  store.put=record(put);
  store.add=record(add);
  return ()=>{index.getAll=getAll;store.get=get;store.getAll=getMany;store.put=put;store.add=add;};
}
async function run(db,n){
  const profile={[LIBRARY_LAYOUT_KEY]:{version:1},[ACCOUNT_EPOCH_KEY]:'session',
    [ACCOUNT_KEY]:{user:{id:userId},token:'a'.repeat(43),expiresAt:Date.now()+3600000}};
  const raw={getKeys:async()=>Object.keys(profile),get:async keys=>structuredClone(Object.fromEntries(keys.map(k=>[k,profile[k]])))};
  const locks={request:(name,{mode},fn)=>fn({name,mode})}; // Single writer.
  const options={db,keyRange:IDBKeyRange,locks};
  // A one-way channel lets the view consume real commit notifications.
  const channel={close(){}};
  const lease=openView?await openApplicationLibrary(raw,{...options,channelFactory:()=>({
    postMessage:data=>channel.onmessage?.({data:structuredClone(data)}),close(){}
  })}):await openRoutedAccountLibrary(raw,options);
  await lease.migrate();
  await lease.set({ornaCloudProgressV1:{userId,mode,settingsScope:scope},shelves:[{id:'reading',name:'default'}]});
  let stats;
  async function measure(phase,fn){
    stats={node:process.version,backend:'fake-indexeddb',phase,n,digests:0,checkpointReads:0,catalogReads:0,scans:0,bookReads:0,writes:0,api:0,pushes:0,
      membershipReads:0,fullMembershipReads:0,membershipRows:0,recordGets:0,idbCatalogReads:0,knownRowsRead:0,catalogWrites:0,knownRowsWritten:0,
      pageReads:0,pageRowsRead:0,pageWrites:0,pageRowsWritten:0};
    const restoreStorage=monitorStorage(stats);
    const original=crypto.subtle.digest;
    crypto.subtle.digest=(...args)=>{stats.digests++;return original.apply(crypto.subtle,args);};
    const start=performance.now();
    try{await fn();}finally{crypto.subtle.digest=original;restoreStorage();}
    stats.ms=+(performance.now()-start).toFixed(2);
    console.log(JSON.stringify(stats));
    const result=stats;stats=null;return result;
  }
  const storage={...lease,
    async get(keys){
      const list=Array.isArray(keys)?keys:[keys];
      if(stats){
        if(list.includes(LIBRARY_KEY))stats.catalogReads++;
        if(list.includes(BOOK_INDEX))stats.scans++;
        stats.bookReads+=list.filter(k=>k.startsWith(BOOK_PREFIX)).length;
      }
      const values=await lease.get(list.filter(k=>k!==ACCOUNT_KEY));
      if(list.includes(ACCOUNT_KEY))values[ACCOUNT_KEY]=profile[ACCOUNT_KEY];
      return values;
    },
    readSnapshot(keys){
      if(stats){
        stats.scans++;
        if(keys.includes(LIBRARY_KEY))stats.catalogReads++;
      }
      return lease.readSnapshot(keys);
    },
    set(...args){if(stats)stats.writes++;return lease.set(...args);}
  };
  if(lease.catalogCheckpoint)storage.catalogCheckpoint=()=>{
    if(stats)stats.checkpointReads++;
    return lease.catalogCheckpoint();
  };
  if(lease.commitCatalogPage)storage.commitCatalogPage=(...args)=>{
    if(stats){stats.writes++;stats.pageWrites++;}
    return lease.commitCatalogPage(...args);
  };
  const rows=[];
  for(let i=0;i<n;i++){
    const payload={kind:'record',source:'online_pdf',url:'https://bench.example/'+i+'.pdf',local_id:null,
      content_hash:null,title:'PDF '+i,category_id:null,reading_status:'unread',created_at:1};
    rows.push({key:await libraryKey(userId,payload),payload,revision:1,sequence:i+1,mutation_id:crypto.randomUUID(),updated_at:10});
  }
  async function request(op,{after,changes}){
    if(stats)stats.api++;
    if(op==='list'){
      const records=rows.slice(after,after+20),next_cursor=after+records.length;
      return structuredClone({records,next_cursor,has_more:next_cursor<rows.length,pdf_metadata_supported:true});
    }
    assert.equal(op,'push');assert.equal(changes.length,1);
    if(stats)stats.pushes++;
    const {key,payload,mutation_id,base_revision,field_times}=changes[0];
    assert.equal(rows.findLast(r=>r.key===key)?.revision??0,base_revision);
    const record=structuredClone({key,payload,mutation_id,field_times,revision:base_revision+1,sequence:rows.length+1,updated_at:20});
    rows.push(record);
    return structuredClone({results:[{key,status:'applied',record}]});
  }
  // Recreate each sync client to exercise durable checkpoints after a worker restart.
  const sync=()=>createCloudLibrary(storage).sync({userId,mode,settingsUpdatedAt:1,request,active:async()=>true});
  const store=createRecordStore(storage);
  if(openView){
    const view=await openApplicationLibrary(raw,{...options,channelFactory:()=>channel});
    const reader=createLibrarySnapshotReader(createRecordStore(view));
    const extras=['shelves','coverStatuses','ornaCloudProgressV1'];
    let snapshot=await reader.read(extras),refresh;
    assert.equal(snapshot.books.length,0);
    view.onChanged.addListener(changes=>{
      reader.invalidate(changes);
      if(changes.libraryReset||recordChanges(changes)||changes.shelves){
        stats.refreshes++;
        refresh=reader.read(extras,{full:!!changes.libraryReset});
      }
    });
    // Drain each committed page so timings and row counts include every
    // refresh, independent of host scheduling or network latency.
    const commit=storage.commitCatalogPage;
    storage.commitCatalogPage=async input=>{
      const revision=await commit(input);
      await view.reconcile();
      snapshot=await refresh;
      return revision;
    };
    try{
      const result=await measure('restore-open-view',async()=>{
        stats.refreshes=0;
        await sync();
        await view.reconcile();
        snapshot=await refresh;
      });
      assert.equal(result.refreshes,Math.ceil(n/20));
      assert.equal(result.pushes,0);
      assert.equal(new Set(snapshot.books.map(b=>b.id)).size,n);
      assert.deepEqual(snapshot.books.map(b=>[b.url,b.title]),rows.map(r=>[r.payload.url,r.payload.title]));
    }finally{view.dispose();lease.dispose();}
    return;
  }
  const restored=await measure('restore',sync);
  assert.equal(restored.pushes,0);assert.equal(restored.api,Math.ceil(n/20));
  assert.equal((await store.identities()).length,n);
  const idle=await measure('noop',sync);
  assert.equal(idle.pushes,0);assert.equal(idle.api,1);

  const catalog=(await lease.get(LIBRARY_KEY))[LIBRARY_KEY];
  assert.equal(catalog.cursor,n);
  for(const row of Object.values(catalog.known))row.pdf_metadata={page_count:42,cover_id:crypto.randomUUID()};
  await lease.set({[LIBRARY_KEY]:catalog});
  const meta=createCloudPdfMetadata({storage:{local:storage}},async()=>{stats.api++;throw Error('Unexpected request');},{getScope:async()=>scope});
  assert.equal((await measure('metadata-complete',()=>meta.sync())).api,0);
  await sync(); // Re-establish the checkpoint after seeding metadata.

  const book=await store.findTracked(rows[0].payload.url);
  await store.update(stampRecordFields({...book,title:'Renamed'},book),book);
  assert.equal((await measure('rename',sync)).pushes,1);
  assert.equal(rows.at(-1).payload.title,'Renamed');
  await sync(); // Consume our own server echo before measuring the next local change.
  const url='https://bench.example/new.pdf';
  await store.enroll(url,()=>({book:{id:crypto.randomUUID(),url,title:'New',tracked:true,kind:'pdf',type:'online',shelfId:'reading',firstOpenedAt:2}}));
  assert.equal((await measure('add',sync)).pushes,1);
  assert.equal(rows.at(-1).payload.url,url);
  assert.equal((await store.identities()).length,n+1);
}
for(const n of sizes){
  const db=await openLibraryDatabase({factory:new IDBFactory()});
  try{await run(db,n);}finally{db.close();}
}
