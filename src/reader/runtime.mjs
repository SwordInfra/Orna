import {ACCOUNT_KEY,cloudCredential,credentialScope} from '../account-client.mjs';
import {openApplicationLibrary} from '../application-library.mjs';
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
  if(kind==='chrome')return true; // independent of billing, preference and settings availability
  const scope=await credentialScope(c);
  const {[CLOUD_KEY]:cfg}=await storage.get(CLOUD_KEY);
  const current=validCredential((await storage.get(ACCOUNT_KEY))[ACCOUNT_KEY]);
  return Boolean(current?.user.id===c.user.id&&scope===await credentialScope(current)&&
    cfg?.userId===c.user.id&&cfg.settingsScope===scope&&readerEnabled(cfg.readerPolicy,kind));
}
export async function readerAccess(browser,kind=browserKind(),{openLibrary=openApplicationLibrary}={}){
  const raw=browser.storage.local;
  if(!validCredential((await raw.get(ACCOUNT_KEY))[ACCOUNT_KEY]))return {allowed:false};
  const lease=await openLibrary(raw);
  const storage={async get(key){
    await lease.assertActive();
    const value=key===ACCOUNT_KEY?await raw.get(key):await lease.get(key);
    await lease.assertActive();return value;
  }};
  try{
    if(!await scopedReaderAllowed(storage,kind))return {allowed:false};
    await lease.assertActive();
    return {allowed:true,accessId:lease.accessId};
  }finally{lease.dispose?.();}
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
