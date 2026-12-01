// The only persistent record layout: one key per book and a compact
// identity index. The index is committed alongside membership changes.
// Record mutations are serialized by the background command queue.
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
  async function list(extras=[]){
    const {[BOOK_INDEX]:index=[],...rest}=await storage.get([BOOK_INDEX,...extras]);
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
  async function replace(books,extras={},previous){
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
    if(Object.keys(patch).length)await storage.set(patch);
    if(removed.length)await storage.remove(removed).catch(()=>{});
  }
  return {get,getMany,list,identities,update,replace};
}
