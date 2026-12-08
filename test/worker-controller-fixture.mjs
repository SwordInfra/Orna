// Domain algorithm fixtures use an injected in-memory store. There is no
// unscoped production worker or page path. Account boundaries are exercised
// separately by the real scoped controller, startup and browser tests.
import {createLibraryController} from '../src/library-controller.mjs';
import {createLibraryServices} from '../src/account-library-services.mjs';
import {createAccountClient} from '../src/account-client.mjs';
import {ensureSchema} from '../src/data-schema.mjs';

export function startDomainController(browser=chrome,{cache}={}){
  const account=createAccountClient(browser),abort=new AbortController();
  const schemaReadyPromise=(async()=>{
    const version=await ensureSchema(browser.storage.local);
    await browser.alarms.create('reading-tick',{periodInMinutes:0.5});
    if(!await browser.alarms.get?.('orna-cloud-progress'))await browser.alarms.create('orna-cloud-progress',{periodInMinutes:2});
    if((await browser.alarms.get?.('orna-cloud-settings'))?.periodInMinutes!==0.5)await browser.alarms.create('orna-cloud-settings',{periodInMinutes:0.5});
    return version;
  })();
  const api=browser;
  api.runtime.id ||= 'domain-fixture';
  api.runtime.getURL ||= p=>'chrome-extension://'+api.runtime.id+'/'+p;
  let controller;
  const services=createLibraryServices(api,{
    authorizedFetch:account.authorizedFetch,cache,
    onSettingsInvalidated:()=>controller?.scheduleSettingsRefresh(),
    onLocalEnabled:()=>controller?.scheduleLibrarySync().catch(()=>{}),
    onMissingCount:book=>controller?.scheduleCover(book,{force:true}).catch(()=>{})
  });
  const accessId='domain-fixture',assertActive=async()=>abort.signal.throwIfAborted();
  const register=(event,fn)=>{
    if(!event)return;
    event.addListener(event===api.runtime.onMessage?(message,sender,reply)=>fn({...message,accessId},{id:api.runtime.id,url:api.runtime.getURL('src/library.html'),...sender},reply):fn);
  };
  controller=createLibraryController({...services,browser:api,lease:{owner:'guest',accessId,assertActive},assertActive,signal:abort.signal,dispose:()=>abort.abort()},{schemaReadyPromise,register});
  return controller;
}
