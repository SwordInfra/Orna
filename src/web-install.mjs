import {browserKind} from './browser/identity.mjs';
export const WEB_INSTALL_URL='https://swordlab.dev/products/orna/download/';
export async function verifyWebInstall(api,message,sender,{userAgent=globalThis.navigator?.userAgent||''}={}){
 if(sender?.url!==WEB_INSTALL_URL)return null;
 if(sender.origin&&sender.origin!=='https://swordlab.dev')return null;
 if(!['orna-crx-install-status','orna-crx-open-library','orna-crx-open-update'].includes(message?.type)||Object.keys(message).length!==1)return null;
 const manifest=api.runtime.getManifest();
 const browser=browserKind(userAgent);
 if(!manifest.key)return {ready:false};
 try{
  if(!['mac','win'].includes((await api.runtime.getPlatformInfo()).os))return {ready:false};
  if(manifest.update_url!=='https://assets.swordlab.dev/orna/crx/update.xml'||manifest.permissions?.includes('nativeMessaging')||!/^[a-p]{32}$/.test(api.runtime.id)||!/\b(?:Chrome|Edg)\//.test(userAgent))return {ready:false};
  if(message.type==='orna-crx-open-library'||message.type==='orna-crx-open-update'){
   // Replace only the requesting install tab, never a different library tab.
   // The tab may have navigated away while the platform check was pending.
   const tabId=sender.tab?.id;
   if(!Number.isInteger(tabId)||tabId<0||sender.frameId!==0)return {ready:false};
   const tab=await api.tabs.get(tabId);
   if(tab.url!==WEB_INSTALL_URL||tab.pendingUrl&&tab.pendingUrl!==WEB_INSTALL_URL)return {ready:false};
   const route=message.type==='orna-crx-open-update'?'src/library.html#settings-update':'src/library.html';
   await api.tabs.update(tabId,{url:api.runtime.getURL(route)});
   return {opened:true};
  }
  return {ready:true,version:manifest.version,browser,id:api.runtime.id,channel:'crx'};
 }catch{return {ready:false};}
}
export function registerWebInstall(api){
 if(typeof api.runtime?.onMessageExternal?.addListener!=='function'||!api.runtime.getManifest?.()?.externally_connectable)return;
 api.runtime.onMessageExternal.addListener((message,sender,reply)=>{
  verifyWebInstall(api,message,sender).then(value=>reply(value??{ready:false}),()=>reply({ready:false}));
  return true;
 });
}
