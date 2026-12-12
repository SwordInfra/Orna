// Native update coordination is owned by the MV3 service worker, not by
// transient popup/options documents. No alarm or persistent keepalive is added.
export const UPDATE_URL='https://assets.swordlab.dev/orna/crx/update.xml';
export const RELEASE_ORIGIN='https://swordlab.dev/*';
export const RELEASE_ENDPOINT='https://swordlab.dev/api/products/orna/update/version';
const LEGACY_RELEASE_ENDPOINT='https://swordlab.dev/api/products/orna/install/crx';
export const UPDATE_STATE_KEY='ornaCrxUpdateStateV2';
export const UPDATE_NAMESPACE='orna-crx-update';
// Session storage is cleared when an extension updates or reloads. Only the
// explicit activation intent crosses that boundary in durable local storage.
export const UPDATE_INTENT_KEY='ornaCrxUpdateActivationIntent';
export const UPDATE_SUCCESS_KEY='ornaCrxUpdateSuccess';
const SUCCESS_TTL=10*60*1000;
const CACHE_MS=5*60*1000,INSTALL_MS=90*1000;
export const isCrxDistribution=manifest=>manifest?.update_url===UPDATE_URL;
const valid=v=>typeof v==='string'&&/^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){2}$/.test(v)&&v.split('.').every(n=>Number(n)<=65535);
function compare(a,b){
 if(!valid(a)||!valid(b))return 0;
 const x=a.split('.').map(Number),y=b.split('.').map(Number);
 for(let i=0;i<3;i++)if(x[i]!==y[i])return x[i]-y[i];
 return 0;
}
const newer=(a,b)=>valid(a)&&valid(b)&&compare(a,b)>0;
const target=s=>s.ready|| (newer(s.latest,s.installed)?s.latest:'');
const working=s=>s.phase==='installing'||s.phase==='restarting';

export async function fetchPublishedVersion(id,fetcher=fetch,timeout=5000){
 const abort=new AbortController();let timer;
 try{
  return await Promise.race([
   new Promise((_,reject)=>{timer=setTimeout(()=>{abort.abort();reject(Error('Release check timed out'));},timeout);}),
   (async()=>{
    const options={cache:'no-store',credentials:'omit',redirect:'error',signal:abort.signal};
    let response=await fetcher(RELEASE_ENDPOINT,options);
    // During rolling deployment, a pre-version-endpoint server may return
    // 404. Never fall back on an authorization error or service failure.
    const legacy=response.status===404;
    if(legacy)response=await fetcher(LEGACY_RELEASE_ENDPOINT,options);
    if(!response.ok)throw Error('Release unavailable');
    const r=await response.json();
    if(!/^[a-p]{32}$/.test(id)||r?.id!==id||!valid(r.version))throw Error('Invalid release metadata');
    if(legacy&&(typeof r.url!=='string'||!/^https:\/\/assets\.swordlab\.dev\/orna\/crx\/releases\/[a-f0-9]{64}\/Orna-[0-9.]+\.crx$/.test(r.url)||
       !r.url.endsWith('/Orna-'+r.version+'.crx')))throw Error('Invalid legacy release metadata');
    return r.version;
   })()
  ]);
 }finally{clearTimeout(timer);}
}

export function createNativeUpdateController(api,{fetcher=fetch,now=Date.now}={}){
 const runtime=api.runtime,installed=runtime.getManifest().version,session=api.storage.session,local=api.storage.local;
 let queue=Promise.resolve();
 const serial=fn=>{const result=queue.then(fn);queue=result.catch(()=>{});return result;};
 const initial=()=>({installed,latest:'',ready:'',phase:'idle',checkedAt:0,deadline:0,attempt:0,dismissed:'',revision:0});
 async function save(s,patch){
  const next={...s,...patch,revision:s.revision+1};
  await session.set({[UPDATE_STATE_KEY]:next});return next;
 }
 async function read(){
  const s=(await session.get(UPDATE_STATE_KEY))[UPDATE_STATE_KEY];
  if(!s||s.installed!==installed)return initial();
  if(working(s)&&s.deadline<=now())return save(s,{phase:'install-error',deadline:0});
  return s;
 }
 const availablePhase=s=>s.ready?'ready':newer(s.latest,installed)?'available':s.latest?'current':'idle';
 async function activate(s){
  if(!newer(s.ready,installed))return s;
  s=await save(s,{phase:'restarting',deadline:now()+INSTALL_MS});
  try{
   await local.set({[UPDATE_INTENT_KEY]:{from:installed,to:s.ready,createdAt:now()}});
   runtime.reload();return s;
  }catch{
   await local.remove(UPDATE_INTENT_KEY).catch(()=>{});
   return save(s,{phase:'install-error',deadline:0});
  }
 }
 function complete(attempt,result,details,error){
  // Capture lastError synchronously in the native callback.
  return serial(async()=>{
   const s=await read();
   if(s.attempt!==attempt||s.phase!=='installing')return s;
   const status=typeof result==='object'?result?.status:result;
   const version=typeof result==='object'?result?.version:details?.version;
   // update_available means discovery, NOT that the CRX has finished staging.
   // Only onUpdateAvailable may establish readiness.
   if(!error&&status==='update_available'&&newer(version,installed)){
    if(!s.latest||newer(version,s.latest))return save(s,{latest:version});
    return s;
   }
   return save(s,{phase:error?'install-error':status==='throttled'?'throttled':status==='no_update'?'native-unavailable':'install-error',deadline:0});
  });
 }
 async function openCompletion(){
  const base=runtime.getURL('src/library.html');
  // A versioned query forces a fresh document even when an old library tab
  // was invalidated by reload. The UI removes the query after routing.
  const url=base+'?updated='+encodeURIComponent(installed)+'#settings-update-success';
  let tab;
  try{
   const tabs=await api.tabs.query({});
   const candidates=tabs.filter(t=>{
    try{const u=new URL(t.url);return u.origin===new URL(base).origin&&u.protocol==='chrome-extension:'&&u.hostname===runtime.id&&u.pathname==='/src/library.html';}
    catch{return false;}
   });
   const existing=candidates.find(t=>t.active)||candidates[0];
   if(existing)tab=await api.tabs.update(existing.id,{url,active:true});
  }catch{/* Existing tab may have disappeared. */}
  if(!tab)tab=await api.tabs.create({url,active:true});
  if(Number.isInteger(tab?.windowId))await api.windows?.update(tab.windowId,{focused:true}).catch(()=>{});
 }
 return {
  onInstalled:details=>serial(async()=>{
   if(details?.reason!=='update')return false;
   const intent=(await local.get(UPDATE_INTENT_KEY))[UPDATE_INTENT_KEY];
   if(!intent)return false;
   // Consume once, even if an unrelated automatic update invalidates it.
   await local.remove(UPDATE_INTENT_KEY);
   if(intent.from!==details.previousVersion||intent.to!==installed||!newer(installed,intent.from)||
      !Number.isFinite(intent.createdAt)||now()<intent.createdAt||now()-intent.createdAt>SUCCESS_TTL)return false;
   await session.set({[UPDATE_SUCCESS_KEY]:{version:installed}});
   await openCompletion();
   return true;
  }),
  consumeSuccess:()=>serial(async()=>{
   const receipt=(await session.get(UPDATE_SUCCESS_KEY))[UPDATE_SUCCESS_KEY];
   if(!receipt)return {version:null};
   await session.remove(UPDATE_SUCCESS_KEY);
   return {version:receipt.version===installed?installed:null};
  }),
  snapshot:()=>serial(read),
  discover:({force=false}={})=>serial(async()=>{
   let s=await read();
   if(!force&&s.checkedAt&&now()-s.checkedAt<CACHE_MS)return s;
   if(!await api.permissions.contains({origins:[RELEASE_ORIGIN]}).catch(()=>false))
    return force&&!working(s)&&!target(s)?save(s,{phase:'check-error'}):s;
   try{
    const version=await fetchPublishedVersion(runtime.id,fetcher);
    const next={...s,latest:version,checkedAt:now()};
    const preserve=working(s)||(['throttled','native-unavailable','install-error'].includes(s.phase)&&target(next)===target(s)&&!!target(s));
    return save(s,{latest:version,checkedAt:next.checkedAt,phase:preserve?s.phase:availablePhase(next)});
   }catch{
    // An unavailable service never erases an already known update or says
    // the installation is current. Leave native readiness intact.
    return working(s)||target(s)?s:save(s,{phase:'check-error'});
   }
  }),
  install:()=>serial(async()=>{
   let s=await read();
   if(working(s))return s;
   if(s.ready)return activate(s);
   if(!newer(s.latest,installed))return s;
   s=await save(s,{phase:'installing',deadline:now()+INSTALL_MS,attempt:s.attempt+1});
   const attempt=s.attempt;
   try{
    const result=runtime.requestUpdateCheck((status,details)=>{
     const error=runtime.lastError?.message;
     void complete(attempt,status,details,error).catch(()=>{});
    });
    // Support Promise-returning bindings as well as callback bindings.
    if(result?.then)void result.then(value=>complete(attempt,value),error=>complete(attempt,null,null,String(error))).catch(()=>{});
   }catch{return save(s,{phase:'install-error',deadline:0});}
   return s;
  }),
  onReady:version=>serial(async()=>{
   let s=await read();
   if(!newer(version,installed)||s.ready&&newer(s.ready,version))return s;
   if(s.phase==='restarting')return s;
   const intentional=s.phase==='installing';
   s=await save(s,{ready:version,phase:'ready',deadline:0});
   return intentional?activate(s):s;
  }),
  dismiss:()=>serial(async()=>{const s=await read();return target(s)?save(s,{dismissed:target(s)}):s;})
 };
}

export function registerNativeUpdate(api,options){
 const runtime=api.runtime;
 if(!isCrxDistribution(runtime.getManifest?.()))return null;
 const controller=createNativeUpdateController(api,options);
 runtime.onUpdateAvailable?.addListener(({version})=>{void controller.onReady(version).catch(()=>{});});
 runtime.onInstalled?.addListener(details=>{void controller.onInstalled(details).catch(()=>{});});
 runtime.onMessage.addListener((message,sender,reply)=>{
  if(message?.namespace!==UPDATE_NAMESPACE||sender?.id!==runtime.id)return;
  // Only our own popup and library can trigger a manual native check/reload.
  let url;try{url=new URL(sender.url);}catch{return;}
  if(url.protocol!=='chrome-extension:'||url.hostname!==runtime.id||!['/src/popup.html','/src/library.html'].includes(url.pathname))return;
  const action=message.action;
  if(action==='consumeSuccess'&&url.pathname!=='/src/library.html')return;
  if(!['snapshot','discover','install','dismiss','consumeSuccess'].includes(action))return;
  controller[action](action==='discover'?{force:message.force===true}:undefined).then(reply,()=>reply({error:true}));
  return true;
 });
 return controller;
}
