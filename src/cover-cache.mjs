const DATABASE = 'weblibrary-covers';
const STORE = 'covers';

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => { request.result.createObjectStore(STORE); };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

async function txStore(mode, apply) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const operation = apply(tx.objectStore(STORE));
    // Never report success on request.onsuccess: the write transaction may
    // still be uncommitted when UI immediately tries to reload the cover.
    let result;
    operation.onsuccess = () => { result = operation.result; };
    operation.onerror = () => reject(operation.error);
    tx.onerror = () => { db.close(); reject(tx.error); };
    tx.onabort = () => { db.close(); reject(tx.error); };
    tx.oncomplete = () => { db.close(); resolve(result); };
  });
}

export async function getCoverBlob(id) {
  return txStore('readonly', store => store.get(id));
}
export async function removeCovers(ids) {
  if(!ids.length)return;
  return txStore('readwrite',store=>{
    for(const id of ids.slice(0,-1))store.delete(id);
    return store.delete(ids.at(-1));
  });
}
export async function removeCover(id) {
  return txStore('readwrite', store => store.delete(id));
}
export async function putCover(id, blob) {
  return txStore('readwrite', store => store.put(blob, id));
}
