import {ACCOUNT_KEY,cloudCredential,credentialScope} from '../account-client.mjs';
import {openAccountLibrary} from '../account-library-storage.mjs';
import {CLOUD_KEY} from '../cloud-progress.mjs';
import {browserKind} from '../browser/identity.mjs';
import {readerEnabled} from './policy.mjs';
import {parseDirectReader} from './route.mjs';

const validCredential=value=>{
  const c=cloudCredential(value);
  return c?.user?.id&&!c.activationRequired&&!c.onlineLeaseBlocked?c:null;
};
export async function scopedReaderAllowed(storage,kind=browserKind()){
  const c=validCredential((await storage.get(ACCOUNT_KEY))[ACCOUNT_KEY]);
  if(!c)return false; // guest/native opening must never load cloud settings
  const scope=await credentialScope(c);
  const {[CLOUD_KEY]:cfg}=await storage.get(CLOUD_KEY);
  const current=validCredential((await storage.get(ACCOUNT_KEY))[ACCOUNT_KEY]);
  return Boolean(current?.user.id===c.user.id&&scope===await credentialScope(current)&&
    cfg?.userId===c.user.id&&cfg.settingsScope===scope&&readerEnabled(cfg.readerPolicy,kind));
}
export async function readerAccess(browser,kind=browserKind()){
  const raw=browser.storage.local;
  const lease=await openAccountLibrary(raw);
  const storage={async get(key){
    await lease.assertActive();
    const value=key===ACCOUNT_KEY?await raw.get(key):await lease.get(key);
    await lease.assertActive();return value;
  }};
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
