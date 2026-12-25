// Storage-compatible operations for bulk library work. On IndexedDB the
// membership array is synthesized only when a caller explicitly requests it.
// Single-address commands use native lookups and transactions instead.
export const BOOK_INDEX='bookIndex';
export const BOOK_PREFIX='book:';
export const bookKey=id=>BOOK_PREFIX+id;
export const recordChanges=changes=>Object.keys(changes).some(k=>k===BOOK_INDEX||k.startsWith(BOOK_PREFIX));
export function identity(book){
  return {id:book.id,url:book.url,tracked:book.tracked,kind:book.kind==='web'?'web':'pdf',...(book.type==='local'&&book.cloudLocalId?{type:'local',cloudLocalId:book.cloudLocalId}:{}),...(book.cloudReader?{cloudReader:book.cloudReader}:{})};
}
const equal=(a,b)=>a===b||JSON.stringify(a)===JSON.stringify(b);
export function createRecordStore(storage){
  async function identities(){
    return (await storage.get(BOOK_INDEX))[BOOK_INDEX]||[];
  }
  async function get(id){
    return (await storage.get(bookKey(id)))[bookKey(id)]||undefined;
  }
  async function getMany(ids){
    if(!ids.length)return [];
    const values=await storage.get(ids.map(bookKey));
    return ids.map(id=>values[bookKey(id)]).filter(Boolean);
  }
  async function readIndex(extras=[]){
    const {[BOOK_INDEX]:index=[],...rest}=await storage.get([BOOK_INDEX,...extras]);
    return {index,...rest};
  }
  // An IndexedDB membership scan already materializes each complete row.
  // Reuse it for bulk callers instead of issuing a second get per book.
  const readSnapshot=extras=>storage.readSnapshot?.(extras);
  async function list(extras=[]){
    const snapshot=await readSnapshot(extras);
    if(snapshot)return snapshot;
    const {index,...rest}=await readIndex(extras);
    return {...rest,books:await getMany(index.map(e=>e.id))};
  }
  async function update(book,previous,extras={}){
    if(!previous||previous.id!==book.id)throw Error('Record identity mismatch');
    const patch={...extras};
    if(!equal(book,previous))patch[bookKey(book.id)]=book;
    if(!equal(identity(book),identity(previous))){
      const index=await identities();
      patch[BOOK_INDEX]=index.map(e=>e.id===book.id?identity(book):e);
    }
    if(Object.keys(patch).length)await storage.set(patch);
  }
  async function replace(books,extras={},previous,options){
    const old=previous??(await list()).books;
    const prior=new Map(old.map(b=>[b.id,b])),next=new Map(books.map(b=>[b.id,b]));
    if(next.size!==books.length)throw Error('Duplicate record ID');
    const patch={...extras};
    const index=books.map(identity);
    if(!equal(old.map(identity),index))patch[BOOK_INDEX]=index;
    for(const book of books)if(!equal(prior.get(book.id),book))patch[bookKey(book.id)]=book;
    const removed=[...prior.keys()].filter(id=>!next.has(id)).map(bookKey);
    // Tombstone together with the membership change so a failed cleanup
    // cannot make a deleted record accessible by ID or resurrect it.
    for(const key of removed)patch[key]=null;
    const result=Object.keys(patch).length?await storage.set(patch,options):undefined;
    if(removed.length){
      await storage.remove(removed).catch(()=>{});
      await storage.removeAnnotations?.(removed.map(key=>key.slice(BOOK_PREFIX.length))).catch(()=>{});
    }
    return result;
  }
  return {get,getMany,list,readIndex,readSnapshot,identities,update,replace,
    readView:storage.readView?.bind(storage),
    findTracked:url=>storage.findTracked(url),
    shelves:async()=>(await storage.get('shelves')).shelves??[],
    enroll:(url,prepare)=>storage.enroll(url,prepare)
  };
}

// Each page keeps its own cache. IndexedDB validates the previous snapshot
// in the same transaction as its updates. Legacy stores reread the index.
// Change notifications can invalidate keys but never supply book values.
export function createLibrarySnapshotReader(store){
  let cache=null,cursor,dirty=new Set(),tail=Promise.resolve();
  function invalidate(changes){
    for(const key of Object.keys(changes))if(key.startsWith(BOOK_PREFIX))dirty.add(key.slice(BOOK_PREFIX.length));
  }
  function read(extras=[],{full=true}={}){
    const task=tail.then(async()=>{
      const changed=dirty;dirty=new Set();
      try{
        const view=await store.readView?.(extras,full?undefined:cursor);
        if(view){
          if(!view.incremental)cache=new Map();
          for(const book of view.books)if(book.tracked)cache.set(book.id,book);
          cursor=view.cursor;
          return {...view.data,books:[...cache.values()]};
        }
        cursor=undefined;
        const snapshot=!store.readView&&await store.readSnapshot?.(extras);
        if(snapshot){
          const next=new Map();
          for(const book of snapshot.books)if(book.tracked===true){
            const unchanged=!full&&!changed.has(book.id)&&cache?.get(book.id);
            next.set(book.id,unchanged||book);
          }
          cache=next;
          return {...snapshot,books:[...next.values()]};
        }
        const {index,...rest}=await store.readIndex(extras);
        const previous=full||!cache?new Map():cache;
        const ids=index.filter(entry=>entry.tracked===true).map(entry=>entry.id);
        const needed=ids.filter(id=>!previous.has(id)||changed.has(id));
        const fresh=new Map((await store.getMany(needed)).map(book=>[book.id,book]));
        const next=new Map();
        for(const id of ids){
          // Never resurrect a missing/deleted key from the old snapshot.
          const book=fresh.get(id)??(!changed.has(id)?previous.get(id):undefined);
          if(book?.tracked===true)next.set(id,book);
        }
        cache=next;
        return {...rest,books:[...next.values()]};
      }catch(error){cache=null;cursor=undefined;throw error;}
    });
    // Serialize reads so a late result cannot replace a newer snapshot.
    tail=task.catch(()=>{});
    return task;
  }
  return {read,invalidate};
}
