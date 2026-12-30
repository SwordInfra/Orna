import {WHOLE_CACHE_LIMIT} from './loading.mjs';

const request=r=>new Promise((resolve,reject)=>{
  r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
});
function openDatabase(){
  return new Promise((resolve,reject)=>{
    const r=indexedDB.open('orna-reader-pdf',1);
    let blocked=false;
    r.onupgradeneeded=()=>{
      r.result.createObjectStore('entries');
      r.result.createObjectStore('bodies');
    };
    r.onblocked=()=>{blocked=true;reject(Error('PDF cache blocked'));};
    r.onsuccess=()=>{if(blocked)r.result.close();else resolve(r.result);};
    r.onerror=()=>reject(r.error);
  });
}

// Keep recency metadata small. Never copy other books into memory to evict
// them, and commit their removal and the new body in one transaction.
async function transact(run){
  const db=await openDatabase();
  try{
    const tx=db.transaction(['entries','bodies'],'readwrite');
    const done=new Promise((resolve,reject)=>{
      tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);
    });
    const result=run(tx.objectStore('entries'),tx.objectStore('bodies'));
    result.catch(()=>{try{tx.abort();}catch{}});
    return (await Promise.all([result,done]))[0];
  }finally{db.close();}
}

export async function clearPdfCache(accessId,recordId){
  if(!accessId)return;
  try{
    await transact(async(entries,bodies)=>{
      // Delete blocks by key even if their index entry was corrupted.
      for(const store of [entries,bodies]){
        for(const key of await request(store.getAllKeys())){
          if(Array.isArray(key)&&key[0]===accessId&&(recordId===undefined||key[1]===recordId))
            store.delete(key);
        }
      }
      // Invalidate in-flight saves even when the deleted book had no cached body.
      entries.put({epoch:crypto.randomUUID()},'epoch');
    });
  }catch{/* A disabled cache must not prevent deleting a book or signing out. */}
}

async function digest(bytes){
  const hash=await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('');
}

// Authorization and the current source identity come from this navigation.
// A lock page's ETag is never evidence of a private document's version.
function binding(accessId,record,stream,cloudKey){
  if(!accessId||!record?.tracked||!record.recordId||!Number.isSafeInteger(record.createdAt))return;
  const version=cloudKey?
    record.sourceKind==='cloud'&&typeof record.cacheVersion==='string'&&/^[\w-]{43}$/.test(record.cacheVersion)&&
      ['cloud',cloudKey,record.cacheVersion]:
    !record.sourceKind&&stream.etag&&['stream',stream.source.split('#')[0],stream.etag];
  if(version)return digest(new TextEncoder().encode(JSON.stringify([record.createdAt,...version])));
}
const nextUse=all=>1+all.reduce((last,item)=>Math.max(last,item.used),0);
const matches=(item,key)=>item.key[0]===key[0]&&item.key[1]===key[1];

async function readIndex(entries){
  const rows=await request(entries.getAll());
  return {epoch:rows.find(row=>row.epoch)?.epoch,all:rows.filter(row=>row.key)};
}

async function lookup(key,version,limit=WHOLE_CACHE_LIMIT){
  let epoch,verifiedHash,prior;
  const hit=await transact(async(entries,bodies)=>{
    // Fetch the immutable handle with its metadata in the same transaction.
    // Only a matching version and size may trigger a read of the PDF bytes.
    const [index,blob]=await Promise.all([readIndex(entries),request(bodies.get(key))]);
    epoch=index.epoch;
    const item=index.all.find(entry=>matches(entry,key));
    prior=item;
    if(item?.version!==version||item.blocks||!(item.size>0&&item.size<=limit)||
       !(blob instanceof Blob)||blob.size!==item.size)return;
    entries.put({...item,used:nextUse(index.all)},key);
    // All writes have been queued. Overlap the checksum with the LRU commit.
    // transact waits for both, including an abort after a successful digest.
    const bytes=new Uint8Array(await blob.arrayBuffer());
    if(await digest(bytes)===item.hash){verifiedHash=item.hash;return bytes;}
  });
  return {hit,epoch,verifiedHash,prior};
}

// The shelf has the signed version before the MIME document starts.
// A miss never downloads anything here. Larger books stay on the normal
// Reader path to bound temporary memory even if navigation is abandoned.
export async function prepareCachedPdf(accessId,book,source,onVerified){
  if(!source?.key||!source.cacheVersion||!book?.tracked)return;
  const record={recordId:book.id,tracked:true,createdAt:book.firstOpenedAt??0,
    sourceKind:'cloud',cacheVersion:source.cacheVersion};
  try{
    const version=await binding(accessId,record,null,source.key);
    if(version){
      const {hit,epoch,verifiedHash}=await lookup([accessId,book.id],version,16*1024*1024);
      if(hit)onVerified?.(JSON.stringify([version,epoch,verifiedHash]));
      return hit;
    }
  }catch{/* The Reader can retry a local lookup after a transient failure. */}
}

// One LRU entry per book. A complete body uses the original key; sparse
// bodies use [account,book,offset]. Never expose a block as a complete PDF.
function evict(entries,bodies,item){
  entries.delete(item.key);
  bodies.delete(item.key);
  if(item.blocks)for(const offset of item.blocks)bodies.delete([...item.key,offset]);
}

function retain(entries,bodies,all,item,maxBytes,maxBooks){
  let total=item.size,count=1;
  for(const other of all.sort((a,b)=>b.used-a.used)){
    if(matches(other,item.key))continue;
    // A worker may have slept through the previous account's logout.
    if(other.key[0]!==item.key[0]||++count>maxBooks||(total+=other.size)>maxBytes)
      evict(entries,bodies,other);
  }
  entries.put({...item,used:nextUse(all)},item.key);
}

async function store(key,version,epoch,blob,hash,maxBytes,maxBooks,prior){
  await transact(async(entries,bodies)=>{
    const index=await readIndex(entries);
    // Check before eviction in this transaction so a stale writer cannot replace newer data.
    if(index.epoch!==epoch)return;
    const previous=index.all.find(item=>matches(item,key));
    if(previous&&previous.version!==version&&previous.version!==prior?.version)return;
    if(previous?.blocks)evict(entries,bodies,previous);
    retain(entries,bodies,index.all,{key,version,hash,size:blob.size},maxBytes,maxBooks);
    bodies.put(blob,key);
  });
}

function validRange({length,chunkSize,etagHash}){
  return Number.isSafeInteger(length)&&Number.isSafeInteger(chunkSize)&&length>chunkSize&&chunkSize>0&&
    typeof etagHash==='string'&&/^[a-f0-9]{64}$/.test(etagHash);
}

const sameRange=(item,range)=>item?.blocks&&item.version===range.version&&item.etagHash===range.etagHash&&
  item.length===range.length&&item.chunkSize===range.chunkSize;
const blockSize=(range,start)=>Math.min(range.chunkSize,range.length-start);

async function cachedBlock(range,epoch,start){
  const {key}=range;
  const part=await transact(async(entries,bodies)=>{
    const [index,data]=await Promise.all([readIndex(entries),request(bodies.get([...key,start]))]);
    const item=index.all.find(row=>matches(row,key));
    if(index.epoch!==epoch||!sameRange(item,range)||!item.blocks.includes(start)||
       !(data?.blob instanceof Blob)||data.blob.size!==blockSize(range,start))return;
    item.blocks=item.blocks.filter(offset=>offset!==start);
    item.blocks.push(start);
    entries.put({...item,used:nextUse(index.all)},key);
    return data;
  });
  if(!part)return;
  const data=new Uint8Array(await part.blob.arrayBuffer());
  if(await digest(data)===part.hash)return data;
}

async function storeBlock(range,epoch,prior,start,blob,hash,maxBytes,maxBooks){
  const {key}=range;
  await transact(async(entries,bodies)=>{
    const {epoch:live,all}=await readIndex(entries);
    if(epoch!==live)return;
    let item=all.find(row=>matches(row,key));
    if(!sameRange(item,range)){
      // Only the verified first block may start a new version. Do not let
      // an older tab's late writes displace a more recently opened file.
      if(start!==0||item&&(item.version!==prior?.version||item.etagHash!==prior?.etagHash))return;
      if(item)evict(entries,bodies,item);
      item={...range,size:0,blocks:[]};
    }
    if(item.blocks.includes(start))item.blocks=item.blocks.filter(offset=>offset!==start);
    else item.size+=blob.size;
    item.blocks.push(start);
    // Keep the first block for a new parser and evict the coldest others.
    while(item.size>maxBytes){
      const offset=item.blocks.find(n=>n!==0);
      if(offset===undefined)throw Error('PDF block exceeds cache budget');
      item.blocks.splice(item.blocks.indexOf(offset),1);
      item.size-=blockSize(item,offset);
      bodies.delete([...key,offset]);
    }
    if(item.blocks.includes(start))bodies.put({blob,hash},[...key,start]);
    retain(entries,bodies,all,item,maxBytes,maxBooks);
  });
}

function cacheRanges(source,{key,version,epoch,prior,signal,current,maxBytes,maxBooks,resumed}){
  const {chunkSize,length,etagHash}=source;
  const range={key,version,chunkSize,length,etagHash};
  const pending=new Map();
  let painted=false,writing;
  async function authorize(){
    signal?.throwIfAborted();
    if(!await current())throw Error('无法读取 PDF。');
    signal?.throwIfAborted();
  }
  function remember(start,data){
    if(signal?.aborted||data.byteLength!==blockSize(range,start))return;
    // PDF.js transfers these buffers immediately. Bound snapshots held
    // while parsing or waiting for IndexedDB, even during a full text search.
    if(pending.size>=8||pending.has(start))return;
    try{
      const blob=new Blob([data]);
      pending.set(start,blob);
      if(painted)flush();
    }catch{/* A cache miss never prevents rendering. */}
  }
  function flush(){
    writing??=Promise.resolve().then(async()=>{
      for(const [start,blob] of pending){
        try{
          const hash=await digest(await blob.arrayBuffer());
          await authorize();
          await storeBlock(range,epoch,prior,start,blob,hash,maxBytes,maxBooks);
        }catch{/* Cache writes are optional. */}
        finally{pending.delete(start);}
      }
      writing=undefined;
    });
    return writing;
  }
  if(!resumed)remember(0,source.initialData);
  return {hit:false,save(){painted=true;return flush();},bytes:{...source,async read(begin,end){
    await authorize();
    if(!Number.isSafeInteger(begin)||begin<0||begin>=length||begin%chunkSize||end!==begin+blockSize(range,begin))
      throw Error('Invalid PDF range');
    const local=await cachedBlock(range,epoch,begin).catch(()=>undefined);
    signal?.throwIfAborted();
    const data=local??await source.read(begin,end);
    await authorize();
    if(!local)remember(begin,data);
    return data;
  }}};
}

// The caller supplies the already authorized single-use download. Only a
// successful first paint may commit a snapshot. Cache failure is a miss.
export async function readCachedPdf({accessId,record,stream,cloudKey,signal,download,current,prepared,resume},
  {maxBytes=256*1024*1024,maxBooks=32}={}){
  signal?.throwIfAborted();
  const key=[accessId,record?.recordId];
  // Only a matching cloud handoff can provide the checked bytes. Recheck
  // the live book below on either path. Never turn a denial into a download.
  let version,epoch,prior;
  let hit=cloudKey&&prepared?await prepared():undefined;
  signal?.throwIfAborted();
  if(!hit){
    try{
      version=await binding(accessId,record,stream,cloudKey);
      if(version)({hit,epoch,prior}=await lookup(key,version));
    }catch{version=undefined;}
  }
  signal?.throwIfAborted();
  if(hit){
    if(!await current())throw Error('无法读取 PDF。');
    signal?.throwIfAborted();
    return {bytes:hit,hit:true};
  }
  let resumed;
  if(cloudKey&&version&&resume&&prior?.version===version&&prior.blocks&&validRange(prior)){
    const initialData=await cachedBlock(prior,epoch,0).catch(()=>undefined);
    if(initialData){
      if(!await current())throw Error('无法读取 PDF。');
      signal?.throwIfAborted();
      const {length,chunkSize,etagHash}=prior;
      resumed=await resume({length,chunkSize,etagHash,initialData});
    }
  }
  signal?.throwIfAborted();
  const bytes=resumed??await download();
  if(typeof bytes.read==='function'){
    if(!cloudKey||!version||!validRange(bytes)||bytes.chunkSize>maxBytes)return {bytes,hit:false};
    return cacheRanges(bytes,{key,version,epoch,prior,signal,current,maxBytes,maxBooks,resumed});
  }
  if(version&&bytes.byteLength>0&&bytes.byteLength<=Math.min(maxBytes,WHOLE_CACHE_LIMIT)){
    try{
      // PDF.js transfers and detaches bytes.buffer. Snapshot before handing
      // it off and calculate integrity in parallel with the first render.
      let pending=new Blob([bytes]);
      const integrity=digest(bytes).catch(()=>null);
      return {bytes,async save(){
        const blob=pending;pending=null;
        try{
          const hash=await integrity;
          if(blob&&hash&&!signal?.aborted&&await current()&&!signal?.aborted)
            await store(key,version,epoch,blob,hash,maxBytes,maxBooks,prior);
        }catch{/* Quota, account changes and unavailable storage are harmless. */}
      }};
    }catch{/* Not enough memory for a snapshot. */}
  }
  return {bytes};
}
