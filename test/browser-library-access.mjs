// Test-only access to the active, account-scoped library.
const raw=chrome.storage.local;
// Polling helpers share one application channel per document and epoch.
let active;
function dispose(){
  const previous=active;
  active=undefined;
  previous?.then(access=>access.dispose(),()=>{});
}
globalThis.addEventListener?.('pagehide',dispose);
async function lease(){
  const {openApplicationLibrary}=await import(chrome.runtime.getURL('src/application-library.mjs'));
  const previous=active;
  if(previous){
    try{
      const access=await previous;
      await access.assertActive();
      return access;
    }catch{
      if(active===previous)dispose();
    }
  }
  return active??=openApplicationLibrary(raw);
}
export async function storage(){return lease();}
export async function records(){
  const {createRecordStore}=await import(chrome.runtime.getURL('src/record-store.mjs'));
  return createRecordStore(await storage());
}
export async function send(message){
  const access=await lease();
  return chrome.runtime.sendMessage(['weblibrary','orna-cloud','orna-pdf-storage'].includes(message.namespace)?{...message,accessId:access.accessId}:message);
}
export async function cache(){
  const base=await import(chrome.runtime.getURL('src/cover-cache.mjs')),access=await lease();
  const {createScopedCoverCache}=await import(chrome.runtime.getURL('src/scoped-cover-cache.mjs'));
  return createScopedCoverCache(access,base);
}
