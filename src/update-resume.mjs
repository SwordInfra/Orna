import {newer} from './installed-update.mjs';

export const UPDATE_RESUME_KEY='ornaUpdateResume';
const TTL=30*60*1000;
const integer=value=>Number.isInteger(value)&&value>=0;
const pageKind=(api,url)=>['popup','library'].find(kind=>{
 const base=api.runtime.getURL('src/'+kind+'.html');
 return url===base||url?.startsWith(base+'#');
});

// Persist only explicit update intent. The browser may destroy every extension
// document and the service worker on reload; the new runtime restores once.
export function createUpdateResume(api,{now=Date.now}={}){
 const storage=api.storage.local;
 const current=()=>api.runtime.getManifest().version;
 let restoring,claiming;
 async function read(){
  const pending=(await storage.get(UPDATE_RESUME_KEY))[UPDATE_RESUME_KEY];
  if(!pending)return null;
  if(!newer(pending.target,pending.from)||!['popup','library'].includes(pending.kind)||
     !Number.isFinite(pending.startedAt)||now()-pending.startedAt>TTL||now()<pending.startedAt){
   await storage.remove(UPDATE_RESUME_KEY);return null;
  }
  return pending;
 }
 const active=pending=>pending&&(current()===pending.target||newer(current(),pending.target));
 async function prepare(target,sender){
  const kind=pageKind(api,sender?.url),from=current();
  if(!kind||!newer(target,from))return null;
  let windowId=sender.tab?.windowId;
  if(!integer(windowId)){
   try{windowId=(await api.windows.getLastFocused()).id;}catch{}
  }
  const pending={target,from,kind,startedAt:now(),
   ...(integer(windowId)?{windowId}:{}),
   ...(kind==='library'&&integer(sender.tab?.id)?{tabId:sender.tab.id}:{})};
  await storage.set({[UPDATE_RESUME_KEY]:pending});
  return pending;
 }
 async function cancel(pending){
  if(!pending)return;
  const stored=await read();
  if(stored?.startedAt===pending.startedAt&&stored.target===pending.target&&!stored.restored)
   await storage.remove(UPDATE_RESUME_KEY);
 }
 async function openLibrary(pending){
  const url=api.runtime.getURL('src/library.html');
  // Never navigate a tab that the user has since used for something else.
  if(integer(pending.tabId)){
   try{
    const tab=await api.tabs.get(pending.tabId);
    if(pageKind(api,tab.url)==='library'){
     await api.tabs.update(tab.id,{url:tab.url,active:true});return tab.id;
    }
   }catch{}
  }
  const options={url,active:true,...(integer(pending.windowId)?{windowId:pending.windowId}:{})};
  try{return (await api.tabs.create(options))?.id;}
  catch(error){
   if(!integer(pending.windowId))throw error;
   return (await api.tabs.create({url,active:true}))?.id;
  }
 }
 async function restore(){
  if(restoring)return restoring;
  restoring=(async()=>{
   if(!api.runtime.getManifest().key)return false;
   const pending=await read();
   if(!active(pending)||pending.restored)return false;
   // Persist the one-shot restoration attempt before opening any view.
   // A worker restart cannot open duplicate windows.
   await storage.set({[UPDATE_RESUME_KEY]:{...pending,restored:true}});
   if(pending.kind==='popup'&&typeof api.action?.openPopup==='function'){
    try{
     await api.action.openPopup(integer(pending.windowId)?{windowId:pending.windowId}:{});
     await storage.set({[UPDATE_RESUME_KEY]:{...pending,restored:true,delivery:'popup'}});
     return true;
    }catch{/* Older Chromium versions and unavailable popup/window fall back. */}
   }
   try{
    const deliveryTab=await openLibrary(pending);
    await storage.set({[UPDATE_RESUME_KEY]:{...pending,restored:true,delivery:'library',...(integer(deliveryTab)?{deliveryTab}:{})}});
    return true;
   }catch{return false;}// The next manually opened view can still show success.
  })();
  try{return await restoring;}finally{restoring=null;}
 }
 async function claim(sender){
  // Let restoration select the actual destination before another existing
  // extension tab can consume the notification.
  if(restoring)await restoring;
  while(claiming)await claiming;
  claiming=(async()=>{
   if(!api.runtime.getManifest().key)return null;
   const pending=await read();
   if(!active(pending)||!pending.restored)return null;
   const kind=pageKind(api,sender?.url);
   if(!kind||(pending.delivery&&pending.delivery!==kind))return null;
   if(pending.delivery==='library'&&integer(pending.deliveryTab)&&sender.tab?.id!==pending.deliveryTab){
    // If the intended tab no longer exists, the next open library may claim.
    try{const tab=await api.tabs.get(pending.deliveryTab);if(pageKind(api,tab.url)==='library')return null;}catch{}
   }
   await storage.remove(UPDATE_RESUME_KEY);
   return current();
  })();
  try{return await claiming;}finally{claiming=null;}
 }
 return {prepare,cancel,restore,claim};
}
