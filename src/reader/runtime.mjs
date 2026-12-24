import {ACCOUNT_KEY,ACCOUNT_EPOCH_KEY,cloudCredential,credentialScope,sameCredential} from '../account-client.mjs';
import {openApplicationLibrary} from '../application-library.mjs';
import {CLOUD_KEY} from '../cloud-progress.mjs';
import {browserKind} from '../browser/identity.mjs';
import {readerEnabled} from './policy.mjs';
import {parseDirectReader} from './route.mjs';
import {translationRequest} from './translation.mjs';
import {AI_CONFIG_URL,DEEPSEEK_ORIGIN,chatRequest,safeModelError} from './ai-transport.mjs';
import {CHAT_PORT} from './chat-client.mjs';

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
export function installReaderRuntime(browser,ready,accountClient,{openLibrary,fetcher}={}){
  const access=()=>Promise.resolve(ready).then(()=>readerAccess(browser,browserKind(),{openLibrary})).catch(()=>({allowed:false}));
  const senderRoute=sender=>sender?.id===browser.runtime.id&&sender.frameId===0&&
    parseDirectReader(sender.url,browser.runtime.getURL('src/reader/reader.html'));
  const current=async()=>validCredential((await browser.storage.local.get(ACCOUNT_KEY))[ACCOUNT_KEY]);
  async function runModel(direct,controller,request){
    const {signal}=controller;
    await ready;
    const expected=await current();
    const matches=value=>value?.user.id===expected?.user.id&&sameCredential(value,expected);
    // A token refresh within the same session is fine. Logout, a new sign-in
    // or loss of access must also interrupt a response already streaming.
    const changed=(changes,area)=>{
      if(area!=='local')return;
      if(changes[ACCOUNT_EPOCH_KEY]||changes[ACCOUNT_KEY]&&!matches(validCredential(changes[ACCOUNT_KEY].newValue)))controller.abort();
    };
    const assertActive=async()=>{
      const grant=await access();
      if(!grant.allowed||grant.accessId!==direct.accessId||!matches(await current()))throw Error('translation_unavailable');
      signal.throwIfAborted();
    };
    const credential=async()=>{
      const response=await accountClient.authorizedFetch(AI_CONFIG_URL,{method:'GET',credentials:'omit',redirect:'error',cache:'no-store',
        signal:AbortSignal.any([signal,AbortSignal.timeout(10000)])},expected);
      if(!response.ok)throw Error('translation_unavailable');
      return response.json();
    };
    browser.storage.onChanged.addListener(changed);
    try{
      signal.throwIfAborted();
      if(!await browser.permissions.contains({origins:[DEEPSEEK_ORIGIN]}))throw Error('translation_permission');
      return await request({credential,assertActive,fetcher,signal});
    }finally{browser.storage.onChanged.removeListener(changed);}
  }
  browser.runtime.onConnect?.addListener(port=>{
    if(port.name!==CHAT_PORT)return;
    const direct=senderRoute(port.sender);
    if(!accountClient||!direct){port.disconnect();return;}
    const controller=new AbortController();
    let connected=true;
    port.onDisconnect.addListener(()=>{connected=false;controller.abort();});
    function send(data){
      if(!connected)return;
      try{port.postMessage(data);}catch{connected=false;controller.abort();}
    }
    function start(message){
      port.onMessage.removeListener(start);
      void runModel(direct,controller,deps=>chatRequest(message?.messages,{...deps,onDelta:delta=>send({delta})}))
        .then(()=>send({done:true}),error=>send({error:safeModelError(error)}));
    }
    port.onMessage.addListener(start);
  });
  browser.runtime.onMessage.addListener((message,sender,reply)=>{
    if(message?.namespace!=='orna-reader'||!['authorize','translate'].includes(message.type))return false;
    const direct=senderRoute(sender);
    if(!direct)return false;
    if(message.type==='translate'){
      if(!accountClient)return false;
      void runModel(direct,new AbortController(),deps=>translationRequest(message,deps))
        .then(text=>reply({ok:true,text}),error=>reply({ok:false,error:safeModelError(error)}));
      return true;
    }
    access().then(value=>reply({ok:true,...(value.accessId===direct.accessId?value:{allowed:false})}),()=>reply({ok:false,allowed:false}));
    return true;
  });
}
