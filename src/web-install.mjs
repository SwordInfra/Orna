import {browserKind} from './browser/identity.mjs';
export const WEB_INSTALL_URL='https://swordlab.dev/products/orna/download/';
export async function verifyWebInstall(api,message,sender,{userAgent=globalThis.navigator?.userAgent||''}={}){
 if(sender?.url!==WEB_INSTALL_URL&&sender?.url!==WEB_INSTALL_URL+'#macos-install')return null;
 if(sender.origin&&sender.origin!=='https://swordlab.dev')return null;
 if(!['orna-install-status','orna-browser-install-status','orna-crx-install-status','orna-crx-open-library'].includes(message?.type)||Object.keys(message).length!==1)return null;
 const manifest=api.runtime.getManifest();
 const browser=browserKind(userAgent);
 if(!manifest.key)return {ready:false};
 try{
  if((await api.runtime.getPlatformInfo()).os!=='mac')return {ready:false};
  if(message.type==='orna-crx-install-status'||message.type==='orna-crx-open-library'){
   if(manifest.update_url!=='https://assets.swordlab.dev/orna/crx/update.xml'||manifest.permissions?.includes('nativeMessaging')||!/^[a-p]{32}$/.test(api.runtime.id)||!/\b(?:Chrome|Edg)\//.test(userAgent))return {ready:false};
   if(message.type==='orna-crx-open-library'){
    await api.runtime.openOptionsPage();
    return {opened:true};
   }
   return {ready:true,version:manifest.version,browser,id:api.runtime.id,channel:'crx'};
  }
  // Browser-native installation has no companion app. Keep this probe
  // separate from the existing installer verification protocol until cutover.
  if(message.type==='orna-browser-install-status'){
   if(!/\b(?:Chrome|Edg)\//.test(userAgent))return {ready:false};
   return {ready:true,version:manifest.version,browser};
  }
  if(!manifest.permissions?.includes('nativeMessaging'))return {ready:false};
  const key='ornaNativeActivationProfile';
  let profile=(await api.storage.local.get(key))[key];
  if(typeof profile!=='string'||!/^[-a-f0-9]{36}$/.test(profile)){
   profile=crypto.randomUUID();await api.storage.local.set({[key]:profile});
  }
  const reply=await api.runtime.sendNativeMessage('dev.swordlab.orna',{version:manifest.version,browser,profile});
  if(reply?.version!==manifest.version)return {ready:false};
  return {ready:true,version:manifest.version,browser};
 }catch{return {ready:false};}
}
export function registerWebInstall(api){
 if(typeof api.runtime?.onMessageExternal?.addListener!=='function'||!api.runtime.getManifest?.()?.externally_connectable)return;
 api.runtime.onMessageExternal.addListener((message,sender,reply)=>{
  verifyWebInstall(api,message,sender).then(value=>reply(value??{ready:false}),()=>reply({ready:false}));
  return true;
 });
}
