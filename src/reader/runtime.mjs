import {ACCOUNT_KEY,ACCOUNT_EPOCH_KEY,cloudCredential,sameCredential} from '../account-client.mjs';
import {openApplicationLibrary} from '../application-library.mjs';
import {isMimeSender} from './route.mjs';
import {translationRequest} from './translation.mjs';
import {AI_CONFIG_URL,DEEPSEEK_ORIGIN,chatRequest,safeModelError} from './ai-transport.mjs';
import {CHAT_PORT} from './chat-client.mjs';

const validCredential=value=>{
  const c=cloudCredential(value);
  return typeof c?.user?.id==='string'&&c.user.id&&!c.activationRequired&&!c.onlineLeaseBlocked?c:null;
};
// A missing credential selects the local guest library. An invalid or
// blocked credential must never silently redirect a signed-in reader there.
export async function scopedReaderAllowed(storage){
  const value=(await storage.get(ACCOUNT_KEY))[ACCOUNT_KEY];
  return value===undefined||Boolean(validCredential(value));
}
export async function readerAccess(browser,{openLibrary=openApplicationLibrary}={}){
  const raw=browser.storage.local;
  if(!await scopedReaderAllowed(raw))return {allowed:false};
  const lease=await openLibrary(raw);
  try{
    // Activation or device access can change without rotating the epoch.
    const value=(await raw.get(ACCOUNT_KEY))[ACCOUNT_KEY];
    if(value!==undefined&&!validCredential(value))return {allowed:false};
    await lease.assertActive();
    return {allowed:true,accessId:lease.accessId,signedIn:value!==undefined};
  }finally{lease.dispose?.();}
}
export function installReaderRuntime(browser,ready,accountClient,{openLibrary,fetcher}={}){
  const access=()=>Promise.resolve(ready).then(()=>readerAccess(browser,{openLibrary})).catch(()=>({allowed:false}));
  const current=async()=>validCredential((await browser.storage.local.get(ACCOUNT_KEY))[ACCOUNT_KEY]);
  // Each request must present the library grant issued to this Reader.
  async function runModel(accessId,controller,request){
    const {signal}=controller;
    if(typeof accessId!=='string'||!accessId)throw Error('translation_unavailable');
    await ready;
    const expected=await current();
    if(!expected)throw Error('translation_unavailable');
    const matches=value=>value?.user.id===expected?.user.id&&sameCredential(value,expected);
    // A token refresh within the same session is fine. Logout, a new sign-in
    // or loss of access must also interrupt a response already streaming.
    const changed=(changes,area)=>{
      if(area!=='local')return;
      if(changes[ACCOUNT_EPOCH_KEY]||changes[ACCOUNT_KEY]&&!matches(validCredential(changes[ACCOUNT_KEY].newValue)))controller.abort();
    };
    const assertActive=async()=>{
      const grant=await access();
      if(!grant.allowed||!grant.signedIn||grant.accessId!==accessId||!matches(await current()))throw Error('translation_unavailable');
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
    if(!accountClient||!isMimeSender(port.sender,browser)){port.disconnect();return;}
    const controller=new AbortController();
    let connected=true;
    port.onDisconnect.addListener(()=>{connected=false;controller.abort();});
    function send(data){
      if(!connected)return;
      try{port.postMessage(data);}catch{connected=false;controller.abort();}
    }
    function start(message){
      port.onMessage.removeListener(start);
      void runModel(message?.accessId,controller,deps=>chatRequest(message?.messages,{...deps,onDelta:delta=>send({delta})}))
        .then(()=>send({done:true}),error=>send({error:safeModelError(error)}));
    }
    port.onMessage.addListener(start);
  });
  browser.runtime.onMessage.addListener((message,sender,reply)=>{
    if(message?.namespace!=='orna-reader'||!['authorize','translate'].includes(message.type))return false;
    if(!isMimeSender(sender,browser))return false;
    if(message.type==='translate'){
      if(!accountClient)return false;
      void runModel(message.accessId,new AbortController(),deps=>translationRequest(message,deps))
        .then(text=>reply({ok:true,text}),error=>reply({ok:false,error:safeModelError(error)}));
      return true;
    }
    access().then(value=>reply({ok:true,...value}));
    return true;
  });
}
