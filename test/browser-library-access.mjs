// Test-only API adapter for actual browser extension profiles. The fallback
// exists solely to inspect the historical pre-isolation upgrade fixture.
const raw=chrome.storage.local;
// Polling helpers share one application channel per document and epoch.
// The pinned pre-isolation version has neither a marker nor this module.
let active;
function dispose(){
  const previous=active;
  active=undefined;
  previous?.then(access=>access.dispose(),()=>{});
}
globalThis.addEventListener?.('pagehide',dispose);
async function lease(){
  if(!(await raw.get('ornaAccountLibraryLayoutV1')).ornaAccountLibraryLayoutV1)return null;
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
export async function storage(){return await lease()||raw;}
export async function records(){
  const {createRecordStore}=await import(chrome.runtime.getURL('src/record-store.mjs'));
  return createRecordStore(await storage());
}
export async function send(message){
  const access=await lease();
  return chrome.runtime.sendMessage(access&&['weblibrary','orna-cloud','orna-pdf-storage'].includes(message.namespace)?{...message,accessId:access.accessId}:message);
}
export async function cache(){
  const base=await import(chrome.runtime.getURL('src/cover-cache.mjs')),access=await lease();
  if(!access)return base;
  const {createScopedCoverCache}=await import(chrome.runtime.getURL('src/scoped-cover-cache.mjs'));
  return createScopedCoverCache(access,base);
}

// Read the active epoch's actual session observations. The legacy branch
// exists only for the historical upgrade fixture.
export async function visualSessions(){
  // Session observations need only the epoch identifier, not a library DB.
  const scoped=(await raw.get('ornaAccountLibraryLayoutV1')).ornaAccountLibraryLayoutV1;
  const access=scoped?await (await import(chrome.runtime.getURL('src/account-library-storage.mjs'))).openAccountLibrary(raw):null;
  const key=access?'ornaLibrarySession:'+access.accessId+':chromeVisualProgressSessions':'chromeVisualProgressSessions';
  const values=await chrome.storage.session.get(key);
  await access?.assertActive();
  return values[key]||{};
}
