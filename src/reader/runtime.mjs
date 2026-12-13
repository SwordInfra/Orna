import {ACCOUNT_KEY,ACCOUNT_EPOCH_KEY,cloudCredential,credentialScope} from '../account-client.mjs';
import {openAccountLibrary} from '../account-library-storage.mjs';
import {CLOUD_KEY} from '../cloud-progress.mjs';
import {browserKind} from '../browser/identity.mjs';
import {readerEnabled} from './policy.mjs';
import {parseDirectReader,readerPage} from './route.mjs';

export function mimeApi(browser){
  return browser.mimeHandler??globalThis.browser?.mimeHandler;
}
export async function scopedReaderAllowed(storage,kind=browserKind()){
  const {[ACCOUNT_KEY]:value,[CLOUD_KEY]:cfg}=await storage.get([ACCOUNT_KEY,CLOUD_KEY]);
  const c=cloudCredential(value);
  return Boolean(c?.user?.id&&!c.activationRequired&&!c.onlineLeaseBlocked&&cfg?.userId===c.user.id&&
    cfg.settingsScope===await credentialScope(c)&&readerEnabled(cfg.readerPolicy,kind));
}
export async function readerAccess(browser,kind=browserKind()){
  const api=mimeApi(browser);
  if(!api?.getMimeHandlerOptions||!api?.setMimeHandlerOptions)return {allowed:false};
  const raw=browser.storage.local;
  const lease=await openAccountLibrary(raw);
  const storage={async get(keys){const scoped=await lease.get(CLOUD_KEY);const account=await raw.get(ACCOUNT_KEY);await lease.assertActive();return {...scoped,...account};}};
  if(!await scopedReaderAllowed(storage,kind))return {allowed:false};
  await lease.assertActive();
  return {allowed:true,accessId:lease.accessId};
}
export function installReaderRuntime(browser,ready){
  const api=mimeApi(browser);
  let queue=Promise.resolve();
  const access=()=>Promise.resolve(ready).then(()=>readerAccess(browser)).catch(()=>({allowed:false}));
  function reconcile(){
    queue=queue.catch(()=>{}).then(async()=>{
      if(!api?.setMimeHandlerOptions||!api?.getMimeHandlerOptions)return;
      const allowed=(await access()).allowed;
      const options=await api.getMimeHandlerOptions('application/pdf');
      if(options?.enabled!==allowed)await api.setMimeHandlerOptions('application/pdf',{enabled:allowed});
    }).catch(()=>{});
    return queue;
  }
  browser.storage.onChanged.addListener((changes,area)=>{
    if(area==='local'&&Object.keys(changes).some(key=>key===ACCOUNT_KEY||key===ACCOUNT_EPOCH_KEY||key.endsWith(':'+CLOUD_KEY)))void reconcile();
  });
  browser.alarms.onAlarm.addListener(alarm=>{if(alarm.name==='orna-cloud-settings')void reconcile();});
  browser.runtime.onInstalled?.addListener(()=>{void reconcile();});
  browser.runtime.onStartup?.addListener(()=>{void reconcile();});
  browser.runtime.onMessage.addListener((message,sender,reply)=>{
    if(message?.namespace!=='orna-reader'||message.type!=='authorize')return false;
    const base=browser.runtime.getURL('src/reader/reader.html');
    if(sender.id!==browser.runtime.id||!readerPage(sender.url,base))return false;
    const direct=parseDirectReader(sender.url,base);
    access().then(value=>reply({ok:true,...(direct&&(sender.frameId!==0||value.accessId!==direct.accessId)?{allowed:false}:value)}),()=>reply({ok:false,allowed:false}));
    return true;
  });
  void reconcile();
}
