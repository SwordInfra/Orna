// Browser worker entry. Register MV3 listeners synchronously; the readiness
// promise gates every library operation until the account layout is committed.
import {registerWebInstall} from './web-install.mjs';
import {registerNativeUpdate} from './crx-update-controller.mjs';
import {installAccountBackground} from './account-background.mjs';
import {createAccountClient,ACCOUNT_KEY,ACCOUNT_EPOCH_KEY} from './account-client.mjs';
import {ensureSchema} from './data-schema.mjs';
import {initializeAccountLibraries} from './account-library-storage.mjs';
import {installReaderRuntime} from './reader/runtime.mjs';
import {createAccountLibraryRouter} from './account-library-router.mjs';

registerWebInstall(chrome);
registerNativeUpdate(chrome);
const accountClient=createAccountClient(chrome);
const ready=(async()=>{
  const version=await ensureSchema(chrome.storage.local);
  await chrome.storage.local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'});
  await initializeAccountLibraries(chrome.storage.local);
  // Installations created before auth epochs need a stable initial epoch.
  // Legacy credential upgrades can rotate their scope but are not logins.
  const epoch=(await chrome.storage.local.get(ACCOUNT_EPOCH_KEY))[ACCOUNT_EPOCH_KEY];
  if(typeof epoch!=='string'||!epoch)await chrome.storage.local.set({[ACCOUNT_EPOCH_KEY]:crypto.randomUUID()});
  await chrome.alarms.create('reading-tick',{periodInMinutes:0.5});
  if(!await chrome.alarms.get?.('orna-cloud-progress'))await chrome.alarms.create('orna-cloud-progress',{periodInMinutes:2});
  if((await chrome.alarms.get?.('orna-cloud-settings'))?.periodInMinutes!==0.5)await chrome.alarms.create('orna-cloud-settings',{periodInMinutes:0.5});
  if((await chrome.alarms.get?.('orna-device-heartbeat'))?.periodInMinutes!==1)await chrome.alarms.create('orna-device-heartbeat',{periodInMinutes:1});
  return version;
})();
const controller=createAccountLibraryRouter(chrome,accountClient,{schemaReadyPromise:ready});
installReaderRuntime(chrome,ready,accountClient);
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  if(message?.namespace!=='orna-schema'||message.type!=='ready'||sender.id!==chrome.runtime.id||!sender.url?.startsWith(chrome.runtime.getURL('src/')))return false;
  ready.then(version=>reply({ok:true,version}),()=>reply({ok:false,error:'schema_unavailable'}));
  return true;
});
async function maintain(){
  await ready;
  await accountClient.maintain();
}
const heartbeat=()=>ready.then(()=>accountClient.heartbeat());
chrome.alarms.onAlarm.addListener(alarm=>{
  if(alarm.name==='orna-device-heartbeat')void heartbeat().catch(()=>{});
  if(alarm.name==='orna-cloud-settings')void maintain().catch(()=>{});
});
chrome.runtime.onStartup?.addListener(()=>{void heartbeat().catch(()=>{});});
chrome.runtime.onInstalled?.addListener(()=>{void heartbeat().catch(()=>{});});
globalThis.addEventListener?.('online',()=>{void heartbeat().then(maintain).then(controller.online).catch(()=>{});});
installAccountBackground(chrome,controller.onLogin,fetch,()=>ready,accountClient);
ready.then(async()=>{
  const c=(await chrome.storage.local.get(ACCOUNT_KEY))[ACCOUNT_KEY];
  if(c?.token&&!c.user?.id)await accountClient.status();
}).catch(()=>{});
