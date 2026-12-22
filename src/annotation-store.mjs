// Keep highlight geometry off the catalog/list and progress write paths. The
// dirty index lets a restarted worker retry just the books with local edits.
export function createAnnotationStore(owner,{factory=globalThis.indexedDB}={}){
  if(!owner)throw Error('Missing annotation owner');
  let opening;
  function open(){
    if(!opening)opening=new Promise((resolve,reject)=>{
      const request=factory.open('orna-reader-annotations',1);
      request.onupgradeneeded=()=>{
        const books=request.result.createObjectStore('books',{keyPath:['owner','id']});
        books.createIndex('dirty',['owner','dirty']);
      };
      request.onsuccess=()=>{
        const db=request.result;
        db.onversionchange=()=>{db.close();opening=null;};
        db.onclose=()=>{opening=null;};
        resolve(db);
      };
      request.onerror=()=>reject(request.error);
    }).catch(error=>{opening=null;throw error;});
    return opening;
  }
  async function run(mode,fn){
    const db=await open();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('books',mode);
      const request=fn(tx.objectStore('books'));
      tx.oncomplete=()=>resolve(request?.result);
      tx.onabort=()=>reject(tx.error||Error('Annotation transaction aborted'));
    });
  }
  return {
    get:async id=>(await run('readonly',books=>books.get([owner,id])))?.value,
    put:(id,value)=>run('readwrite',books=>books.put({owner,id,dirty:value.base?1:0,value})),
    remove:ids=>run('readwrite',books=>{for(const id of ids)books.delete([owner,id]);}),
    dirty:async()=>(await run('readonly',books=>books.index('dirty').getAllKeys([owner,1]))).map(key=>key[1])
  };
}
