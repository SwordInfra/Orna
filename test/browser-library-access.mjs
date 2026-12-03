// Test-only API adapter for actual browser extension profiles. The fallback
// exists solely to inspect the historical pre-isolation upgrade fixture.
const raw=chrome.storage.local;
async function lease(){
  if(!(await raw.get('ornaAccountLibraryLayoutV1')).ornaAccountLibraryLayoutV1)return null;
  const {openAccountLibrary}=await import(chrome.runtime.getURL('src/account-library-storage.mjs'));
  return openAccountLibrary(raw);
}
export async function storage(){return await lease()||raw;}
export async function records(){
  const {createRecordStore}=await import(chrome.runtime.getURL('src/record-store.mjs'));
  return createRecordStore(await storage());
}
export async function send(message){
  const access=await lease();
  return chrome.runtime.sendMessage(access&&['weblibrary','orna-cloud','orna-pdf-storage','orna-legacy-recovery'].includes(message.namespace)?{...message,accessId:access.accessId}:message);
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
  const access=await lease();
  const key=access?'ornaLibrarySession:'+access.accessId+':chromeVisualProgressSessions':'chromeVisualProgressSessions';
  const values=await chrome.storage.session.get(key);
  await access?.assertActive();
  return values[key]||{};
}
