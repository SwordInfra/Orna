// Transactional account-owned storage core.
import {isActivityKey,isLocalActivityDay,ACTIVITY_PREFIX} from './reading-activity.mjs';
import {recordSource,normalizePdfUrl,normalizeWebUrl,findTrackedRecord} from './core.mjs';
import {getReadingStatus} from './reading-status.mjs';
import {compareRecords,PAGE_SIZE} from './record-pagination.mjs';
import {BOOK_INDEX,BOOK_PREFIX,identity} from './record-store.mjs';
import {LIBRARY_KEY,payload,catalogReadAt} from './cloud-library.mjs';

const DATABASE='orna-library',VERSION=3;
const RECORDS='records',STATE='state',META='metadata';
const metadataKeys=new Set(['shelves','coverStatuses',LIBRARY_KEY,'ornaCloudProgressV1','ornaPdfStorageV1','ornaCloudSyncStatusV1']);
const MAX_DIRTY_IDS=128;
const indexes={
  all:[],status:['status'],source:['source'],sourceStatus:['source','status'],
  category:['category'],categoryStatus:['category','status'],
  categorySource:['category','source'],categorySourceStatus:['category','source','status']
};
const order=['recent','first','id'];
const request=r=>new Promise((resolve,reject)=>{
  r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
});
export function openLibraryDatabase({factory=globalThis.indexedDB,keyRange=globalThis.IDBKeyRange}={}){
  if(!factory)return Promise.reject(Error('IndexedDB unavailable'));
  return new Promise((resolve,reject)=>{
    const r=factory.open(DATABASE,VERSION);
    let blocked=false;
    r.onupgradeneeded=event=>{
      const db=r.result;
      if(event.oldVersion===0){
        const records=db.createObjectStore(RECORDS,{keyPath:['owner','id']});
        for(const [name,dimensions] of Object.entries(indexes))
          records.createIndex(name,['owner','trackedKey',...dimensions,...order]);
        records.createIndex('membership',['owner','ordinal']);
        db.createObjectStore(STATE);
        db.createObjectStore(META,{keyPath:['owner','key']});
      }
      // The address index uses existing fields. IndexedDB backfills all owners
      // inside the upgrade transaction without rewriting books or revisions.
      const records=r.transaction.objectStore(RECORDS);
      if(event.oldVersion<2)records.createIndex('address',['owner','trackedKey','source','book.url','ordinal']);
      if(event.oldVersion>0){
        const tx=r.transaction;
        backfillSearch(records,tx.objectStore(STATE),keyRange).catch(()=>tx.abort());
      }
    };
    r.onerror=()=>reject(r.error);
    r.onblocked=()=>{blocked=true;reject(Error('Library database upgrade blocked'));};
    r.onsuccess=()=>{
      const db=r.result;db.onversionchange=()=>db.close();
      if(blocked)db.close();else resolve(db);
    };
  });
}
async function transact(db,mode,run){
  const tx=db.transaction([RECORDS,STATE,META],mode);
  const committed=new Promise((resolve,reject)=>{
    tx.oncomplete=resolve;
    tx.onabort=()=>reject(tx.error||new DOMException('Transaction aborted','AbortError'));
  });
  // Only await IDB requests inside a transaction. Never await network or
  // chrome.storage: the transaction may auto-commit.
  const result=Promise.resolve().then(()=>run(tx.objectStore(RECORDS),tx.objectStore(STATE),tx.objectStore(META)));
  result.catch(()=>{try{tx.abort();}catch{}});
  const [operation,completion]=await Promise.allSettled([result,committed]);
  if(operation.status==='rejected')throw operation.reason;
  if(completion.status==='rejected')throw completion.reason;
  return operation.value;
}
// Domain values are plain structured-cloneable objects and arrays. Treat
// unknown object types conservatively as changed rather than drop a write.
function equal(a,b){
  if(Object.is(a,b))return true;
  if(!a||!b||typeof a!=='object'||typeof b!=='object')return false;
  if(Array.isArray(a)!==Array.isArray(b))return false;
  if(Object.getPrototypeOf(a)!==Object.getPrototypeOf(b))return false;
  if(!Array.isArray(a)&&Object.getPrototypeOf(a)!==Object.prototype)return false;
  const keys=Object.keys(a);
  return keys.length===Object.keys(b).length&&keys.every(k=>Object.hasOwn(b,k)&&equal(a[k],b[k]));
}
// The UI revision includes covers, activity and progress. Only changes to
// the cloud representation (including derived reading status) need a push.
function catalogChange(old,book){
  if(!old?.tracked&&!book.tracked)return;
  if(old&&(old.tracked!==book.tracked||old.shelfId!==book.shelfId))return 'full';
  const before=old&&payload(old),after=payload(book);
  if(old&&equal(before,after)&&equal(old.libraryFieldTimes,book.libraryFieldTimes)&&catalogReadAt(old)===catalogReadAt(book))return;
  if(!after||old&&(before?.source!==after.source||before.local_id!==after.local_id||before.url!==after.url))return 'full';
  return 'record';
}
function nextCheckpoint(previous,sync,catalog,full,dirty){
  const libraryRevision=previous.libraryRevision+(full||dirty.size?1:0);
  if(sync?.synced){
    const marker={libraryRevision,syncedRevision:libraryRevision,dirtyIds:[]};
    for(const key of ['userId','cursor','settingsUpdatedAt','metadataSupported','readTimesSupported'])
      if(catalog[key]!==undefined)marker[key]=catalog[key];
    return marker;
  }
  // An unfinished sync or incomplete change list cannot authorize a skip.
  if(!sync&&!full&&previous.syncedRevision!==undefined){
    const dirtyIds=[...new Set([...previous.dirtyIds,...dirty])];
    if(dirtyIds.length<=MAX_DIRTY_IDS)return {...previous,libraryRevision,dirtyIds};
  }
  return {libraryRevision};
}
const timestamp=n=>Number.isFinite(n)?n:0;
function recordRow(owner,book,ordinal){
  return {owner,id:book.id,ordinal,trackedKey:book.tracked===true?1:0,
    status:getReadingStatus(book),category:book.shelfId??'',source:recordSource(book),
    recent:-timestamp(book.lastOpenedAt),first:-timestamp(book.firstOpenedAt),book};
}
const bucket=(name,values=[])=>JSON.stringify([name,...values]);
function buckets(row){
  if(row?.trackedKey!==1)return [];
  return Object.entries(indexes).map(([name,dimensions])=>bucket(name,dimensions.map(key=>row[key])));
}
function adjustCounts(counts,previous,next){
  const old=buckets(previous),now=buckets(next);
  for(const key of old)if(!now.includes(key)){
    const count=(counts[key]||0)-1;
    if(count<0)throw Error('Library count invariant violated');
    if(count)counts[key]=count;else delete counts[key];
  }
  for(const key of now)if(!old.includes(key))counts[key]=(counts[key]||0)+1;
  return old.some(key=>!now.includes(key))||now.some(key=>!old.includes(key));
}
function selection(owner,{category='all',source='all',readingView='all'}){
  const prefix=[owner,1];let name='';
  for(const [value,label] of [[category,'Category'],[source,'Source'],[readingView,'Status']]){
    if(value!=='all'){name+=label;prefix.push(value);}
  }
  return {name:name?name[0].toLowerCase()+name.slice(1):'all',prefix};
}
function pageBounds(total,page,pageSize){
  const totalPages=Math.max(1,Math.ceil(total/pageSize));
  page=Math.max(1,Math.min(totalPages,Number.isFinite(page)?Math.trunc(page):1));
  const offset=(page-1)*pageSize;
  return {total,totalPages,page,start:total?offset+1:0,end:Math.min(offset+pageSize,total),offset};
}
function readPage(index,range,offset,limit){
  if(!limit)return Promise.resolve([]);
  if(!offset)return request(index.getAll(range,limit));
  return new Promise((resolve,reject)=>{
    const r=index.openCursor(range);let skipped=false;const rows=[];
    r.onerror=()=>reject(r.error);
    r.onsuccess=()=>{
      const cursor=r.result;
      if(!cursor)return resolve(rows);
      if(!skipped){skipped=true;cursor.advance(offset);return;}
      rows.push(cursor.value);
      if(rows.length===limit)resolve(rows);else cursor.continue();
    };
  });
}
const tie=(a,b)=>a.recent===b.recent&&a.first===b.first;
// IDB orders strings by code units; current UI orders equal timestamps by
// localeCompare, stably by original membership order for equal collation.
// Expand just the timestamp groups touching the selected page.
async function orderedPage(index,prefix,range,offset,limit){
  const rows=await readPage(index,range(prefix),offset,limit);
  if(!rows.length)return [];
  const head=rows[0],tail=rows.at(-1);
  const group=r=>range([...prefix,r.recent,r.first]);
  const first=await request(index.getAll(group(head)));
  const last=tie(head,tail)?first:await request(index.getAll(group(tail)));
  // Number of raw rows in the head group skipped by the cursor. This is
  // independent of locale ordering and remains valid after re-sorting.
  const skipped=first.findIndex(r=>r.id===head.id);
  const middle=rows.filter(r=>!tie(r,head)&&!tie(r,tail));
  const combined=tie(head,tail)?first:[...first,...middle,...last];
  combined.sort((a,b)=>a.recent-b.recent||a.first-b.first||
    String(a.id).localeCompare(String(b.id))||a.ordinal-b.ordinal);
  return combined.slice(skipped,skipped+limit).map(r=>r.book);
}
// Compact search rows in membership order. A title change rewrites at most
// one block. Keep locale folding at query time, including after a locale change.
const BLOCK=256;
function searchRow(row){
  if(!row?.trackedKey)return null;
  return [row.id,row.book.title+' '+row.book.url,row.category,row.source,row.recent,row.first,row.ordinal];
}
function searchEdits(){
  const changes=new Map();
  function set(row,value=searchRow(row)){
    const block=Math.floor(row.ordinal/BLOCK),key=row.status+':'+block;
    if(!changes.has(key))changes.set(key,{block,status:row.status,entries:new Map()});
    changes.get(key).entries.set(row.ordinal%BLOCK,value);
  }
  async function flush(state,owner){
    await Promise.all([...changes.values()].map(async({block,status,entries})=>{
      const key=[owner,'search',status,block];
      const current=await request(state.get(key));
      const slots=current?JSON.parse(current):[];
      for(const [slot,value] of entries)slots[slot]=value;
      if(slots.some(Boolean))await request(state.put(JSON.stringify(slots),key));
      else if(current)await request(state.delete(key));
    }));
  }
  return {set,flush,clear:()=>changes.clear()};
}
async function backfillSearch(records,state,keyRange){
  const index=records.index('membership');
  let bounds;
  for(;;){
    const rows=await request(keyRange?index.getAll(bounds,512):index.getAll());
    const owners=new Map();
    for(const row of rows){
      if(!row.trackedKey)continue;
      if(!owners.has(row.owner))owners.set(row.owner,searchEdits());
      owners.get(row.owner).set(row);
    }
    await Promise.all([...owners].map(([owner,edits])=>edits.flush(state,owner)));
    if(!keyRange||rows.length<512)return;
    const last=rows.at(-1);
    bounds=keyRange.lowerBound([last.owner,last.ordinal],true);
  }
}
// Retain at most one compact snapshot per lease while the input is nonempty.
// Bound the additional raw strings to 16 MiB even for two-byte characters.
const MAX_SEARCH_CHARS=8*1024*1024;
function searchCandidates(blocks,term,{category,source}){
  const found=[];
  const plain=/^[\x20-\x7e]+$/.test(term)&&!/[\\"]/.test(term);
  // These characters are unchanged by case folding and JSON encoding.
  const literal=/^[\u3400-\u9fff0-9 ]+$/.test(term);
  for(const block of blocks){
    if(literal&&!block.includes(term))continue;
    // Safe negative test only for literal ASCII in ASCII blocks. Escapes,
    // Unicode and locale-dependent matches still get the exact per-row test.
    if(!literal&&plain&&!/[^\x20-\x7e]/.test(block)&&!block.toLocaleLowerCase().includes(term))continue;
    for(const row of JSON.parse(block)){
      if(!row)continue;
      const [id,text,shelf,kind,recent,first,ordinal]=row;
      if((category!=='all'&&shelf!==category)||
        (source!=='all'&&kind!==source))continue;
      const folded=text.toLocaleLowerCase();
      if(folded.includes(term))found.push({id,folded,lastOpenedAt:-recent,firstOpenedAt:-first,ordinal});
    }
  }
  // Use membership only to break locale ties. A narrower query preserves
  // this order, so pagination and subsequent typing need no further sort.
  return found.sort((a,b)=>compareRecords(a,b)||a.ordinal-b.ordinal);
}
function validateId(id){if(typeof id!=='string'||!id)throw Error('Invalid record ID');}
function validateBook(book){
  if(!book||typeof book!=='object'||Array.isArray(book))throw Error('Invalid record');
  validateId(book.id);
  if(typeof book.tracked!=='boolean'||typeof book.url!=='string'||
    (book.shelfId!=null&&(typeof book.shelfId!=='string'||!book.shelfId)))
    throw Error('Invalid record');
}
function validateMetadata(key){if(!metadataKeys.has(key)&&!isActivityKey(key))throw Error('Invalid library metadata key');}
function unique(values){
  if(new Set(values).size!==values.length)throw Error('Duplicate mutation key');
}
function committedMigration(marker){
  if(marker&&marker.version!==1)throw Error('Unsupported library migration marker');
  return marker?.phase==='committed'||marker?.phase==='complete';
}
export function libraryRoute(marker){
  if(!marker)return 'legacy';
  if(committedMigration(marker))return 'indexeddb';
  // A stopped worker may have copied the old library. Only migration
  // recovery can decide whether the original snapshot is still valid.
  throw Error('Library migration awaiting recovery');
}

export function createIndexedLibrary(db,lease,{keyRange=globalThis.IDBKeyRange}={}){
  const owner=lease?.owner;
  if(typeof owner!=='string'||!owner||typeof lease.assertActive!=='function'||!keyRange)
    throw Error('Invalid account library lease');
  const range=prefix=>keyRange.bound(prefix,[...prefix,[]],false,true);
  const guarded=async(mode,run)=>{
    await lease.assertActive();
    const result=await transact(db,mode,run);
    await lease.assertActive();
    return result;
  };
  const stateKey=key=>[owner,key];
  const readRevision=async state=>(await request(state.get(stateKey('revision'))))??0;
  let searchCache;
  const checkpointKey=stateKey('catalogCheckpoint');
  async function readCheckpoint(state,expected){
    const checkpoint=(await request(state.get(checkpointKey)))??{libraryRevision:0};
    if(expected!==undefined&&expected!==checkpoint.libraryRevision)throw Error('Library revision changed');
    return checkpoint;
  }
  // Pending restore pages belong to the same account and transaction as
  // the books. A normal catalog reader always sees a single logical value.
  const pageRange=()=>range([owner,'catalogPage']);
  async function readMetadata(state,meta,key){
    const stored=request(meta.get([owner,key]));
    if(key!==LIBRARY_KEY)return stored;
    const [base,pages]=await Promise.all([stored,request(state.getAll(pageRange()))]);
    if(!pages.length)return base;
    let cursor=base?.value?.cursor??0;
    const known=base?.value?.known??{};
    for(const page of pages){
      if(page.after!==cursor||owner!=='account:'+page.userId)throw Error('Invalid catalog page chain');
      Object.assign(known,page.known);
      cursor=page.cursor;
    }
    const {after,...header}=pages.at(-1);
    return {owner,key,value:{...header,known}};
  }
  async function trackedRow(records,raw){
    const index=records.index('address');
    const first=(source,address)=>request(index.get(range([owner,1,source,address])));
    // Keep findTrackedRecord precedence, including exact Web fragments and
    // suffixless PDF routes. Membership order breaks ties across PDF sources.
    const web=normalizeWebUrl(raw);
    if(web){
      const exact=await first('web',web);
      if(exact)return exact;
    }
    const pdf=normalizePdfUrl(raw,{allowSuffixlessOnline:true});
    if(!pdf)return;
    const [online,local]=await Promise.all([first('online',pdf),first('local',pdf)]);
    return !online||local&&local.ordinal<online.ordinal?local:online;
  }
  function write(plan){
    return guarded('readwrite',async(records,state,meta)=>{
      const migration=await request(state.get(stateKey('migration')));
      if(migration?.phase==='copied')throw Error('Library migration awaiting cutover');
      const revision=await readRevision(state);
      const {puts,deletes=[],metadata={},removeMetadata=[],expectedRevision,orderIds,sync,
        loaded,loadedMeta,result,page}=await plan(records,meta,state);
      const metaKeys=[...Object.keys(metadata),...removeMetadata];
      if(expectedRevision!==undefined&&expectedRevision!==revision)throw Error('Library revision changed');
      let checkpoint=sync&&await readCheckpoint(state,sync.expectedLibraryRevision);
      let full=!!page||(!sync&&metaKeys.includes(LIBRARY_KEY));
      const dirty=new Set();
      const ids=[...puts.map(b=>b.id),...deletes];
      const previous=loaded??await Promise.all(ids.map(id=>request(records.get([owner,id]))));
      let counts,ordinal,countsChanged=false,ordinalChanged=false,changed=false;
      let rewrote=false,editedId;
      async function adjust(old,next){
        if(JSON.stringify(buckets(old))===JSON.stringify(buckets(next)))return;
        counts??=(await request(state.get(stateKey('counts'))))??{};
        countsChanged=adjustCounts(counts,old,next)||countsChanged;
      }
      const inserts=page?[]:null,search=searchEdits();
      for(let i=0;i<puts.length;i++){
        const book=puts[i],old=previous[i];
        if(old&&equal(old.book,book))continue;
        if(old){
          rewrote=true;
          if(puts.length===1&&!deletes.length&&!orderIds&&old.book.tracked===book.tracked)editedId=book.id;
        }
        if(!full){
          const change=catalogChange(old?.book,book);
          if(change==='record')dirty.add(book.id);
          full=change==='full'||dirty.size>MAX_DIRTY_IDS;
        }
        let position=old?.ordinal;
        if(position===undefined){
          ordinal??=(await request(state.get(stateKey('ordinal'))))??0;
          position=ordinal++;ordinalChanged=true;
        }
        const next=recordRow(owner,book,position);
        await adjust(old,next);
        const moved=old?.status!==next.status;
        if(old?.trackedKey&&(moved||!next.trackedKey))search.set(old,null);
        if(next.trackedKey&&(moved||!equal(searchRow(old),searchRow(next))))search.set(next);
        // An insert must not overwrite an unrelated record with the same ID.
        if(inserts)inserts.push(next);
        else await request(old?records.put(next):records.add(next));
        changed=true;
      }
      // Queue all inserts for this page before waiting for their results.
      // A duplicate aborts the same transaction as the cursor and counts.
      if(inserts)await Promise.all(inserts.map(async row=>request(records.add(row))));
      for(let i=0;i<deletes.length;i++){
        const old=previous[puts.length+i];
        if(!old)continue;
        full=rewrote=true;
        await adjust(old,null);
        if(old.trackedKey)search.set(old,null);
        await request(records.delete([owner,deletes[i]]));changed=true;
      }
      if(orderIds!==undefined){
        const rows=await request(records.index('membership').getAll(range([owner])));
        const byId=new Map(rows.map(row=>[row.id,row]));
        if(rows.length!==orderIds.length||orderIds.some(id=>!byId.has(id)))throw Error('Library membership mismatch');
        if(rows.some((row,i)=>row.id!==orderIds[i])){
          full=rewrote=true;
          search.clear();
          await request(state.delete(range([owner,'search'])));
          for(let i=0;i<orderIds.length;i++){
            const row=byId.get(orderIds[i]);
            if(row.trackedKey)search.set({...row,ordinal:i});
            if(row.ordinal!==i)await request(records.put({...row,ordinal:i}));
          }
          ordinal=orderIds.length;ordinalChanged=true;changed=true;
        }
      }
      await search.flush(state,owner);
      if(page){
        await request(state.add(page,[owner,'catalogPage',page.cursor]));
        changed=true;
      }
      for(const key of metaKeys){
        // A reset, removal, or full save supersedes any partial restore.
        // Clear even when the replacement equals the pre-restore base.
        if(key===LIBRARY_KEY&&await request(state.count(pageRange()))){
          await request(state.delete(pageRange()));
          changed=true;
        }
        const old=loadedMeta&&Object.hasOwn(loadedMeta,key)?loadedMeta[key]:await request(meta.get([owner,key]));
        if(Object.hasOwn(metadata,key)){
          if(old&&equal(old.value,metadata[key]))continue;
          await request(meta.put({owner,key,value:metadata[key]}));changed=true;
        }else if(old){await request(meta.delete([owner,key]));changed=true;}
        else continue;
        if(key==='shelves')full=true;
      }
      if(countsChanged)await request(state.put(counts,stateKey('counts')));
      if(ordinalChanged)await request(state.put(ordinal,stateKey('ordinal')));
      if(sync||full||dirty.size){
        checkpoint??=await readCheckpoint(state);
        const next=nextCheckpoint(checkpoint,sync,metadata[LIBRARY_KEY],full,dirty);
        if(!equal(next,checkpoint))await request(state.put(next,checkpointKey));
        checkpoint=next;
      }
      // Appends and metadata changes preserve every existing position.
      // Record only the latest rewrite, independent of the cloud checkpoint.
      if(changed)await Promise.all([
        request(state.put(revision+1,stateKey('revision'))),
        rewrote&&request(state.put({revision:revision+1,editedId},stateKey('bookRewrite')))
      ]);
      return {revision:revision+(changed?1:0),changed,...result,...(sync?{libraryRevision:checkpoint.libraryRevision}:{})};
    });
  }
  return {
    findTracked:raw=>guarded('readonly',async records=>(await trackedRow(records,raw))?.book),
    enroll(raw,prepare){
      return write(async(records,meta)=>{
        const [row,shelfRow]=await Promise.all([trackedRow(records,raw),request(meta.get([owner,'shelves']))]);
        const previous=row?.book,previousShelves=shelfRow?.value??[];
        // Keep the previous snapshot immutable for identity checks and notifications.
        const prepared=prepare(structuredClone(previous),structuredClone(previousShelves));
        if(!prepared?.book||prepared.then)throw Error('Synchronous enrollment required');
        const {book,shelves}=structuredClone(prepared);
        validateBook(book);
        if(!findTrackedRecord([book],raw)||
          previous&&(!equal(identity(previous),identity(book))||recordSource(previous)!==recordSource(book)))
          throw Error('Enrollment identity mismatch');
        if(shelves!==undefined&&!Array.isArray(shelves))throw Error('Invalid shelves');
        const result={previous,book};
        if(shelves!==undefined)Object.assign(result,{previousShelves,shelves});
        return {puts:[book],loaded:[row],metadata:shelves?{shelves}:{},loadedMeta:{shelves:shelfRow},result};
      });
    },
    commitCatalogPage(input){
      const {books,shelves,after,catalog,expectedLibraryRevision}=structuredClone(input);
      if(!Number.isSafeInteger(expectedLibraryRevision)||expectedLibraryRevision<0||
        !catalog?.userId||owner!=='account:'+catalog.userId||catalog.mode!=='orna_cloud'||catalog.consentRequired||
        !Number.isSafeInteger(after)||after<0||!Number.isSafeInteger(catalog.cursor)||catalog.cursor<=after||
        !Array.isArray(books)||!Array.isArray(shelves)||!catalog.known||
        Object.keys(catalog.known).length>20||books.length>20)throw Error('Invalid catalog page');
      books.forEach(validateBook);
      unique(books.map(b=>b.id));
      return write(async(_records,meta,state)=>{
        const tail=await request(state.openKeyCursor(pageRange(),'prev'));
        const base=tail?null:(await request(meta.get([owner,LIBRARY_KEY])))?.value;
        if((tail?.key[2]??base?.cursor??0)!==after||base&&base.userId!==catalog.userId)
          throw Error('Catalog cursor changed');
        const oldShelves=await request(meta.get([owner,'shelves']));
        // Every row is new. IDB add() rejects duplicate IDs and rolls the
        // page back, so no prior record or membership scan is necessary.
        return {puts:books,loaded:[],metadata:{shelves},loadedMeta:{shelves:oldShelves},
          page:{...catalog,after},sync:{expectedLibraryRevision,synced:false},
          result:{previousShelves:oldShelves?.value}};
      });
    },
    revision:({routed=false}={})=>guarded('readonly',async(_records,state)=>{
      if(!routed)return readRevision(state);
      // A subscription needs a baseline only after cutover. A copied
      // library awaiting recovery has no published revision yet.
      const [marker,revision]=await Promise.all([request(state.get(stateKey('migration'))),readRevision(state)]);
      return committedMigration(marker)?revision:null;
    }),
    catalogCheckpoint:()=>guarded('readonly',(_records,state)=>readCheckpoint(state)),
    async get(id){
      validateId(id);
      return guarded('readonly',async records=>(await request(records.get([owner,id])))?.book);
    },
    async getMany(ids){
      ids.forEach(validateId);
      return guarded('readonly',async records=>(await Promise.all(ids.map(id=>request(records.get([owner,id]))))).filter(Boolean).map(r=>r.book));
    },
    async recoveryBatch(after,limit){
      if(!Number.isSafeInteger(after)||after< -1||!Number.isSafeInteger(limit)||limit<1||limit>1000)
        throw Error('Invalid recovery range');
      return guarded('readonly',async records=>{
        const bounds=keyRange.bound([owner,after],[owner,[]],true,true);
        const rows=await request(records.index('membership').getAll(bounds,limit));
        return {books:rows.map(row=>row.book),next:rows.length===limit?rows.at(-1).ordinal:null};
      });
    },
    list:()=>guarded('readonly',async records=>(await request(records.index('membership').getAll(range([owner])))).map(r=>r.book)),
    activityKeys:()=>guarded('readonly',async(_records,_state,meta)=>
      (await request(meta.getAllKeys(range([owner])))).map(([,key])=>key).filter(isActivityKey)),
    activityDays:()=>guarded('readonly',async(_records,_state,meta)=>Object.fromEntries(
      (await request(meta.getAll(keyRange.bound([owner,ACTIVITY_PREFIX],[owner,ACTIVITY_PREFIX+'\uffff']))))
        .filter(row=>isLocalActivityDay(row.key)&&row.value?.seconds>0).map(row=>[row.key.slice(ACTIVITY_PREFIX.length),row.value.seconds]))),
    async getMetadata(keys){
      keys.forEach(validateMetadata);
      return guarded('readonly',async(_records,state,meta)=>Object.fromEntries((await Promise.all(keys.map(key=>readMetadata(state,meta,key)))).filter(Boolean).map(r=>[r.key,r.value])));
    },
    // A short-lived view cursor describes the cached prefix, including
    // hidden books and gaps. Never use the visible count as an ordinal.
    async readView(keys,cursor){
      keys.forEach(validateMetadata);
      return guarded('readonly',async(records,state,meta)=>{
        const [revision,ordinal,rewrite,values]=await Promise.all([
          readRevision(state),request(state.get(stateKey('ordinal'))),
          cursor&&request(state.get(stateKey('bookRewrite'))),
          Promise.all(keys.map(key=>readMetadata(state,meta,key)))
        ]);
        const next={owner,revision,ordinal};
        const data=Object.fromEntries(values.filter(Boolean).map(r=>[r.key,r.value]));
        const index=records.index('membership');
        let incremental=cursor?.owner===owner&&cursor.revision<=revision&&cursor.ordinal<=ordinal;
        const books=[];
        if(incremental&&rewrite?.revision>cursor.revision){
          // Only a single, immediately following in-place edit can be
          // repaired by ID. Earlier missed edits require a fresh snapshot.
          const row=rewrite.editedId&&rewrite.revision===cursor.revision+1&&
            await request(records.get([owner,rewrite.editedId]));
          if(row)books.push(row.book);
          else incremental=false;
        }
        if(!incremental||cursor.ordinal<ordinal){
          const bounds=incremental?keyRange.bound([owner,cursor.ordinal],[owner,[]],false,true):range([owner]);
          for(const row of await request(index.getAll(bounds)))books.push(row.book);
        }
        return {cursor:next,incremental,data,books};
      });
    },
    // One revision-consistent read for the storage-compatible facade.
    async readKeys(keys,{includeBooks=false,expectedLibraryRevision,routed=false}={}){
      const ids=keys.filter(key=>key.startsWith(BOOK_PREFIX)).map(key=>key.slice(BOOK_PREFIX.length));
      ids.forEach(validateId);
      const names=keys.filter(key=>key!==BOOK_INDEX&&!key.startsWith(BOOK_PREFIX));
      names.forEach(validateMetadata);
      return guarded('readonly',async(records,state,meta)=>{
        if(routed&&libraryRoute(await request(state.get(stateKey('migration'))))==='legacy')return null;
        const [revision,books,values,indexRows]=await Promise.all([
          readRevision(state),Promise.all(ids.map(id=>request(records.get([owner,id])))),
          Promise.all(names.map(key=>readMetadata(state,meta,key))),
          includeBooks||keys.includes(BOOK_INDEX)?request(records.index('membership').getAll(range([owner]))):null,
          // Check stale snapshots before validating their membership. The
          // writer always checks again inside the actual commit transaction.
          expectedLibraryRevision===undefined?null:readCheckpoint(state,expectedLibraryRevision)]);
        const data=Object.fromEntries([...books.filter(Boolean).map(r=>[BOOK_PREFIX+r.id,r.book]),
          ...values.filter(Boolean).map(r=>[r.key,r.value])]);
        if(includeBooks)data.books=indexRows.map(r=>r.book);
        else if(indexRows)data[BOOK_INDEX]=indexRows.map(r=>identity(r.book));
        return {revision,data};
      });
    },
    async mutate({puts=[],deletes=[],metadata={},removeMetadata=[],expectedRevision,orderIds,sync}={}){
      // Snapshot caller data before the first await, including validation of
      // structured-cloneability. No transaction can observe later mutation.
      puts=structuredClone(puts);metadata=structuredClone(metadata);
      deletes=[...deletes];removeMetadata=[...removeMetadata];
      puts.forEach(validateBook);deletes.forEach(validateId);
      if(orderIds!==undefined){orderIds=[...orderIds];orderIds.forEach(validateId);unique(orderIds);}
      unique([...puts.map(b=>b.id),...deletes]);
      const metaKeys=[...Object.keys(metadata),...removeMetadata];
      metaKeys.forEach(validateMetadata);unique(metaKeys);
      if(sync!==undefined){
        if(!metadata[LIBRARY_KEY]||typeof metadata[LIBRARY_KEY]!=='object'||Array.isArray(metadata[LIBRARY_KEY])||
          !Number.isSafeInteger(sync?.expectedLibraryRevision)||sync.expectedLibraryRevision<0||typeof sync.synced!=='boolean')
          throw Error('Invalid catalog sync write');
        sync={expectedLibraryRevision:sync.expectedLibraryRevision,synced:sync.synced};
      }
      return write(()=>({puts,deletes,metadata,removeMetadata,expectedRevision,orderIds,sync}));
    },
    async query({category='all',source='all',readingView='all',search='',page=1,pageSize=PAGE_SIZE,categories=[]}={},{routedPage=false}={}){
      if(!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>1000)throw Error('Invalid page size');
      if(typeof category!=='string'||!['all','web','local','online'].includes(source)||
        !['all','unread','reading','finished'].includes(readingView)||typeof search!=='string'||
        !Array.isArray(categories)||categories.some(c=>typeof c!=='string'))throw Error('Invalid library filter');
      return guarded('readonly',async(records,state,meta)=>{
        // Resolve the selected shelf, counts and rows from one revision. A
        // deletion in another tab must not leave us on a stale filtered page.
        const [revision,counts,stored,marker]=await Promise.all([
          readRevision(state),request(state.get(stateKey('counts'))),
          routedPage&&readMetadata(state,meta,'shelves'),
          routedPage&&request(state.get(stateKey('migration')))
        ]);
        if(routedPage&&libraryRoute(marker)!=='indexeddb')throw Error('Library migration required');
        const shelves=stored?.value?.length?stored.value:[{id:'reading',name:'未分类'}];
        if(routedPage){
          categories=shelves.map(s=>s.id);
          if(category!=='all'&&!categories.includes(category)){
            category='all';source='all';page=1;
          }
        }
        const count=(name,values=[])=>counts?.[bucket(name,values)]??0;
        const readingCounts={all:count('all'),unread:count('status',['unread']),reading:count('status',['reading']),finished:count('status',['finished'])};
        const categoryCounts=Object.fromEntries(categories.map(id=>[id,count('category',[id])]));
        const filters={category,source,readingView,search};
        const {name,prefix}=selection(owner,filters);
        let result;
        const term=search.trim().toLocaleLowerCase();
        if(term){
          const key=JSON.stringify([revision,name,prefix]);
          const cached=searchCache?.key===key?searchCache:null;
          let blocks=cached?.blocks,matches;
          if(cached&&term.includes(cached.term)){
            matches=term===cached.term?cached.matches:cached.matches.filter(row=>row.folded.includes(term));
          }else{
            const bounds=range(readingView==='all'?[owner,'search']:[owner,'search',readingView]);
            blocks??=await request(state.getAll(bounds));
            matches=searchCandidates(blocks,term,filters);
            if(blocks.reduce((sum,block)=>sum+block.length,0)>MAX_SEARCH_CHARS)blocks=undefined;
            // Keep the broader sorted result through refinements so a
            // backspace can restore it without another scan.
            searchCache={key,term,matches,blocks};
          }
          const {offset,...rest}=pageBounds(matches.length,page,pageSize);
          const items=await Promise.all(matches.slice(offset,rest.end).map(async({id})=>(await request(records.get([owner,id]))).book));
          result={...rest,items};
        }else{
          searchCache=undefined;
          const bounds=pageBounds(count(name,prefix.slice(2)),page,pageSize);
          const {offset,...rest}=bounds;
          result={...rest,items:await orderedPage(records.index(name),prefix,range,offset,rest.end-offset)};
        }
        return {...result,revision,readingCounts,categoryCounts,...(routedPage?{shelves}:{})};
      });
    }
  };
}

// Internal migration protocol, deliberately not part of the normal writer API.
// The caller must hold an exclusive legacy-writer barrier across all phases.
export function createIndexedLibraryMigration(db,lease,{keyRange=globalThis.IDBKeyRange}={}){
  const owner=lease?.owner;
  if(typeof owner!=='string'||!owner||typeof lease.assertActive!=='function'||!keyRange)
    throw Error('Invalid account library lease');
  const range=prefix=>keyRange.bound(prefix,[...prefix,[]],false,true);
  const stateKey=key=>[owner,key];
  const guarded=async(mode,run)=>{
    await lease.assertActive();
    const result=await transact(db,mode,run);
    await lease.assertActive();
    return result;
  };
  const status=state=>request(state.get(stateKey('migration')));
  return {
    status:()=>guarded('readonly',(_records,state)=>status(state)),
    async copy({books,metadata,manifest}){
      books=structuredClone(books);metadata=structuredClone(metadata);manifest=structuredClone(manifest);
      books.forEach(validateBook);unique(books.map(b=>b.id));Object.keys(metadata).forEach(validateMetadata);
      return guarded('readwrite',async(records,state,meta)=>{
        const previous=await status(state);
        if(previous)return previous;
        const [recordCount,stateCount,metadataCount]=await Promise.all([
          request(records.count(range([owner]))),request(state.count(range([owner]))),request(meta.count(range([owner])))]);
        if(recordCount||stateCount||metadataCount)throw Error('Nonempty IndexedDB migration destination');
        const rows=books.map((book,i)=>recordRow(owner,book,i)),counts={};
        const search=searchEdits();
        for(const row of rows){
          adjustCounts(counts,null,row);
          if(row.trackedKey)search.set(row);
        }
        await search.flush(state,owner);
        const metadataRows=Object.entries(metadata).map(([key,value])=>({owner,key,value}));
        // Enqueue requests together to avoid an IPC round trip per record.
        const writes=[...rows.map(row=>()=>records.add(row)),
          ...metadataRows.map(row=>()=>meta.put(row)),
          ()=>state.add(counts,stateKey('counts')),
          ()=>state.add(books.length,stateKey('ordinal')),
          ()=>state.add(1,stateKey('revision'))];
        await Promise.all(writes.map(write=>Promise.resolve().then(()=>request(write()))));
        const [stored,storedMetadata,storedCounts]=await Promise.all([
          request(records.index('membership').getAll(range([owner]))),
          request(meta.getAll(range([owner]))),request(state.get(stateKey('counts')))]);
        if(!equal(stored,rows)||!equal(Object.fromEntries(storedMetadata.map(r=>[r.key,r.value])),metadata)||!equal(storedCounts,counts))
          throw Error('IndexedDB migration copy verification failed');
        const marker={version:1,phase:'copied',recordCount:books.length,manifest};
        await request(state.add(marker,stateKey('migration')));
        return marker;
      });
    },
    commit:()=>guarded('readwrite',async(_records,state)=>{
      const marker=await status(state);
      if(marker?.phase!=='copied')throw Error('Invalid migration cutover state');
      if(await request(state.get(stateKey('revision')))!==1)throw Error('Migration destination changed');
      const committed={...marker,phase:'committed'};
      await request(state.put(committed,stateKey('migration')));
      return committed;
    }),
    complete:()=>guarded('readwrite',async(_records,state)=>{
      const marker=await status(state);
      if(marker?.phase==='complete')return marker;
      if(marker?.phase!=='committed')throw Error('Invalid migration cleanup state');
      const complete={version:1,phase:'complete',recordCount:marker.recordCount};
      await request(state.put(complete,stateKey('migration')));
      return complete;
    })
  };
}
