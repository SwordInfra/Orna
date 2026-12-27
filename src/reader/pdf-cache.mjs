import {READER_BYTE_LIMIT} from './loading.mjs';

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
      for(const key of await request(entries.getAllKeys())){
        if(key[0]===accessId&&(recordId===undefined||key[1]===recordId)){
          entries.delete(key);bodies.delete(key);
        }
      }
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

async function lookup(key,version){
  const cached=await transact(async(entries,bodies)=>{
    const all=await request(entries.getAll());
    const item=all.find(entry=>matches(entry,key));
    if(item?.version!==version||!(item.size>0&&item.size<=READER_BYTE_LIMIT))return;
    const blob=await request(bodies.get(key));
    if(!(blob instanceof Blob)||blob.size!==item.size)return;
    entries.put({...item,used:nextUse(all)},key);
    return {blob,hash:item.hash};
  });
  if(cached){
    const bytes=new Uint8Array(await cached.blob.arrayBuffer());
    if(await digest(bytes)===cached.hash)return bytes;
  }
}

async function store(key,version,blob,hash,maxBytes,maxBooks){
  await transact(async(entries,bodies)=>{
    const all=await request(entries.getAll());
    let total=blob.size,count=1;
    for(const item of all.sort((a,b)=>b.used-a.used)){
      if(matches(item,key))continue;
      // A worker may have slept through the previous account's logout.
      if(item.key[0]!==key[0]||++count>maxBooks||(total+=item.size)>maxBytes){
        entries.delete(item.key);bodies.delete(item.key);
      }
    }
    entries.put({key,version,hash,size:blob.size,used:nextUse(all)},key);
    bodies.put(blob,key);
  });
}

// The caller supplies the already authorized single-use download. Only a
// successful first paint may commit a snapshot. Cache failure is a miss.
export async function readCachedPdf({accessId,record,stream,cloudKey,signal,download,current},
  {maxBytes=256*1024*1024,maxBooks=32}={}){
  signal?.throwIfAborted();
  const key=[accessId,record?.recordId];
  let version,hit;
  try{
    version=await binding(accessId,record,stream,cloudKey);
    if(version)hit=await lookup(key,version);
  }catch{version=undefined;}
  signal?.throwIfAborted();
  if(hit){
    if(!await current())throw Error('无法读取 PDF。');
    signal?.throwIfAborted();
    return {bytes:hit,hit:true};
  }
  const bytes=await download();
  if(version&&bytes.byteLength>0&&bytes.byteLength<=Math.min(maxBytes,READER_BYTE_LIMIT)){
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
            await store(key,version,blob,hash,maxBytes,maxBooks);
        }catch{/* Quota, account changes and unavailable storage are harmless. */}
      }};
    }catch{/* Not enough memory for a snapshot. */}
  }
  return {bytes};
}
