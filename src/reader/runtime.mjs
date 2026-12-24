import {ACCOUNT_KEY,cloudCredential,credentialScope,sameCredential} from '../account-client.mjs';
import {openApplicationLibrary} from '../application-library.mjs';
import {CLOUD_KEY} from '../cloud-progress.mjs';
import {browserKind} from '../browser/identity.mjs';
import {readerEnabled} from './policy.mjs';
import {parseDirectReader} from './route.mjs';
import {DEEPSEEK_ORIGIN,TRANSLATION_CONFIG_URL,translationRequest} from './translation.mjs';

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
export function installReaderRuntime(browser,ready,accountClient,{openLibrary}={}){
  const access=()=>Promise.resolve(ready).then(()=>readerAccess(browser,browserKind(),{openLibrary})).catch(()=>({allowed:false}));
  browser.runtime.onMessage.addListener((message,sender,reply)=>{
    if(message?.namespace!=='orna-reader'||!['authorize','translate'].includes(message.type))return false;
    const direct=parseDirectReader(sender.url,browser.runtime.getURL('src/reader/reader.html'));
    if(sender.id!==browser.runtime.id||sender.frameId!==0||!direct)return false;
    if(message.type==='translate'){
      if(!accountClient)return false;
      void (async()=>{
        await ready;
        const expected=validCredential((await browser.storage.local.get(ACCOUNT_KEY))[ACCOUNT_KEY]);
        const assertActive=async()=>{
          const grant=await access(),current=validCredential((await browser.storage.local.get(ACCOUNT_KEY))[ACCOUNT_KEY]);
          if(!grant.allowed||grant.accessId!==direct.accessId||!sameCredential(current,expected))throw Error('translation_unavailable');
        };
        if(!await browser.permissions.contains({origins:[DEEPSEEK_ORIGIN]}))throw Error('translation_permission');
        const credential=async()=>{
          const response=await accountClient.authorizedFetch(TRANSLATION_CONFIG_URL,{method:'GET',credentials:'omit',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10000)},expected);
          if(!response.ok)throw Error('translation_unavailable');
          return response.json();
        };
        const text=await translationRequest(message,{credential,assertActive});
        reply({ok:true,text});
      })().catch(error=>reply({ok:false,error:/^translation_[a-z_]+$/.test(error?.message)?error.message:'translation_unavailable'}));
      return true;
    }
    access().then(value=>reply({ok:true,...(value.accessId===direct.accessId?value:{allowed:false})}),()=>reply({ok:false,allowed:false}));
    return true;
  });
}
