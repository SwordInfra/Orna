// Local synthetic run. BENCH_RECORDS=100,500 node scripts/benchmark-library-sync.mjs
// Reads and writes are counted at the storage API, not inside IDB transactions.
import assert from 'node:assert/strict';
import {IDBFactory,IDBKeyRange} from 'fake-indexeddb';
import {integers} from './benchmark-report.mjs';
import {openLibraryDatabase} from '../src/indexeddb-library.mjs';
import {openRoutedAccountLibrary} from '../src/indexeddb-routing.mjs';
import {LIBRARY_LAYOUT_KEY} from '../src/account-library-storage.mjs';
import {ACCOUNT_KEY,ACCOUNT_EPOCH_KEY} from '../src/account-client.mjs';
import {createRecordStore,BOOK_INDEX,BOOK_PREFIX} from '../src/record-store.mjs';
import {createCloudLibrary,libraryKey,LIBRARY_KEY,stampRecordFields} from '../src/cloud-library.mjs';
import {createCloudPdfMetadata} from '../src/cloud-pdf-metadata.mjs';

const userId='bench',mode='orna_cloud',scope='local-test-only';
const sizes=integers(process.env.BENCH_RECORDS||'100,500,1000,5000',{min:1,max:5000});
async function run(db,n){
  const profile={[LIBRARY_LAYOUT_KEY]:{version:1},[ACCOUNT_EPOCH_KEY]:'session',
    [ACCOUNT_KEY]:{user:{id:userId},token:'a'.repeat(43),expiresAt:Date.now()+3600000}};
  const raw={getKeys:async()=>Object.keys(profile),get:async keys=>structuredClone(Object.fromEntries(keys.map(k=>[k,profile[k]])))};
  const locks={request:(name,{mode},fn)=>fn({name,mode})}; // Single writer.
  const lease=await openRoutedAccountLibrary(raw,{db,keyRange:IDBKeyRange,locks});
  await lease.migrate();
  await lease.set({ornaCloudProgressV1:{userId,mode,settingsScope:scope},shelves:[{id:'reading',name:'default'}]});
  let stats;
  async function measure(phase,fn){
    stats={node:process.version,backend:'fake-indexeddb',phase,n,digests:0,checkpointReads:0,catalogReads:0,scans:0,bookReads:0,writes:0,api:0,pushes:0};
    const original=crypto.subtle.digest;
    crypto.subtle.digest=(...args)=>{stats.digests++;return original.apply(crypto.subtle,args);};
    const start=performance.now();
    try{await fn();}finally{crypto.subtle.digest=original;}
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
