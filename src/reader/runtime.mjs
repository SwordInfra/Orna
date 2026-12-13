import {ACCOUNT_KEY,cloudCredential,credentialScope} from '../account-client.mjs';
import {openAccountLibrary} from '../account-library-storage.mjs';
import {CLOUD_KEY} from '../cloud-progress.mjs';
import {browserKind} from '../browser/identity.mjs';
import {readerEnabled} from './policy.mjs';
import {parseDirectReader} from './route.mjs';

export async function scopedReaderAllowed(storage,kind=browserKind()){
  const {[ACCOUNT_KEY]:value,[CLOUD_KEY]:cfg}=await storage.get([ACCOUNT_KEY,CLOUD_KEY]);
  const c=cloudCredential(value);
  return Boolean(c?.user?.id&&!c.activationRequired&&!c.onlineLeaseBlocked&&cfg?.userId===c.user.id&&
    cfg.settingsScope===await credentialScope(c)&&readerEnabled(cfg.readerPolicy,kind));
}
export async function readerAccess(browser,kind=browserKind()){
  const raw=browser.storage.local;
  const lease=await openAccountLibrary(raw);
  const storage={async get(keys){const scoped=await lease.get(CLOUD_KEY);const account=await raw.get(ACCOUNT_KEY);await lease.assertActive();return {...scoped,...account};}};
  if(!await scopedReaderAllowed(storage,kind))return {allowed:false};
  await lease.assertActive();
  return {allowed:true,accessId:lease.accessId};
}
export function installReaderRuntime(browser,ready){
  const access=()=>Promise.resolve(ready).then(()=>readerAccess(browser)).catch(()=>({allowed:false}));
  browser.runtime.onMessage.addListener((message,sender,reply)=>{
    if(message?.namespace!=='orna-reader'||message.type!=='authorize')return false;
    const direct=parseDirectReader(sender.url,browser.runtime.getURL('src/reader/reader.html'));
    if(sender.id!==browser.runtime.id||sender.frameId!==0||!direct)return false;
    access().then(value=>reply({ok:true,...(value.accessId===direct.accessId?value:{allowed:false})}),()=>reply({ok:false,allowed:false}));
    return true;
  });
}
