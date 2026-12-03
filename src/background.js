// Browser worker entry. Account authentication remains device-scoped.
import {registerWebInstall} from './web-install.mjs';
import {registerNativeUpdate} from './crx-update-controller.mjs';
import {installAccountBackground} from './account-background.mjs';
import {createAccountClient} from './account-client.mjs';
import {createLibraryController} from './library-controller.mjs';

registerWebInstall(chrome);
registerNativeUpdate(chrome);
const accountClient=createAccountClient(chrome);
// The isolated controller is implemented and tested separately. Keep the
// existing layout active until safe legacy recovery and page cutover land.
const controller=createLibraryController(chrome,accountClient);
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  if(message?.namespace!=='orna-schema'||message.type!=='ready'||sender.id!==chrome.runtime.id||!sender.url?.startsWith(chrome.runtime.getURL('src/')))return false;
  controller.ready.then(version=>reply({ok:true,version}),()=>reply({ok:false,error:'schema_unavailable'}));
  return true;
});
globalThis.addEventListener?.('online',controller.online);
installAccountBackground(chrome,controller.onLogin,fetch,()=>controller.ready,accountClient);
