// MV3 event handlers must be registered synchronously at worker startup.
// Dispatch through a controller bound to one epoch, never dynamically
// register a second set of browser listeners after login.
import {createScopedLibraryController} from './library-controller.mjs';
import {recoverLegacyAccount,legacyRecoveryStatus} from './legacy-account-recovery.mjs';
import {openAccountLibrary} from './account-library-storage.mjs';
const namespaces=new Set(['weblibrary','orna-cloud','orna-pdf-storage','orna-cover-progress','orna-cover-access','orna-legacy-recovery']);
export function createAccountLibraryRouter(browser,accountClient,{schemaReadyPromise,fetcher=fetch,cache}={}){
  let active=null,opening=null,closed=false;
  const registered=[];
  function listen(event,fn){
    event?.addListener(fn);
    registered.push(()=>event?.removeListener?.(fn));
  }
  async function current(){
    await schemaReadyPromise;
    if(closed)throw Error('Library router closed');
    const previous=active;
    if(previous){
      try{await previous.controller.assertActive();return previous;}
      catch{if(active===previous){previous.controller.dispose();active=null;}}
    }
    if(!opening){
      opening=(async()=>{
        // Recovery is committed before a new controller reads or mutates
        // this account. Opening a page cannot claim old shared data.
        const lease=await openAccountLibrary(browser.storage.local);
        await recoverLegacyAccount(browser.storage.local,lease);
        await lease.assertActive();
        const handlers=new Map();
        const register=(event,fn)=>{if(event)handlers.set(event,[...(handlers.get(event)||[]),fn]);};
        const controller=await createScopedLibraryController(browser,accountClient,{schemaReadyPromise,fetcher,cache,register});
        try{await controller.ready;await controller.assertActive();if(controller.accessId!==lease.accessId)throw Error('Account library scope changed');if(closed)throw Error('Library router closed');}
        catch(error){controller.dispose();throw error;}
        return active={controller,handlers};
      })().finally(()=>{opening=null;});
    }
    return opening;
  }
  const dispatch=async(event,args)=>{
    const context=await current();
    await context.controller.assertActive();
    for(const fn of context.handlers.get(event)||[])fn(...args);
  };
  const onMessage=browser.runtime.onMessage;
  listen(onMessage,(message,sender,reply)=>{
    if(!namespaces.has(message?.namespace))return false;
    if(sender?.id!==browser.runtime.id||!sender?.url?.startsWith(browser.runtime.getURL('src/')))return false;
    if(message.namespace==='orna-cover-progress'){void dispatch(onMessage,[message,sender]).catch(()=>{});return false;}
    void current().then(async context=>{
      await context.controller.assertActive();
      if(message.namespace==='orna-legacy-recovery'){
        if(message.type!=='status'||message.accessId!==context.controller.accessId){reply({ok:false});return;}
        const status=await legacyRecoveryStatus(browser.storage.local);
        await context.controller.assertActive();
        reply({ok:true,...status});return;
      }
      let answered=false;
      const respond=value=>{if(!answered){answered=true;reply(value);}};
      let pending=false;
      for(const fn of context.handlers.get(onMessage)||[])pending=fn(message,sender,respond)===true||pending;
      if(!pending&&!answered)respond({ok:false,error:'Library request unavailable'});
    }).catch(()=>reply({ok:false,error:'Account library unavailable'}));
    return true;
  });
  for(const event of [browser.storage.onChanged,browser.permissions.onAdded,browser.permissions.onRemoved,browser.tabs.onUpdated,browser.tabs.onActivated,browser.tabs.onRemoved,browser.windows?.onFocusChanged,browser.runtime.onInstalled,browser.runtime.onStartup,browser.alarms.onAlarm]){
    listen(event,(...args)=>{void dispatch(event,args).catch(()=>{});});
  }
  return {
    ready:schemaReadyPromise,
    onLogin:()=>{void current().then(v=>v.controller.onLogin()).catch(()=>{});},
    online:()=>{void current().then(v=>v.controller.online()).catch(()=>{});},
    dispose(){closed=true;active?.controller.dispose();for(const remove of registered)remove();}
  };
}
