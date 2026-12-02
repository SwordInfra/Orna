// Direct-distribution macOS only. No remote executable code is fetched by the
// extension: the registered host owns verification and replacement.
import {newer} from './installed-update.mjs';
export const UPDATE_STATE_KEY='ornaNativeUpdateState';
const INTERVAL=30*60*1000;
export function nativeUpdateRequest(runtime,message){
 return new Promise((resolve,reject)=>{
  const port=runtime.connectNative('dev.swordlab.orna');
  let done=false;
  const finish=(error,value)=>{
   if(done)return;done=true;
   port.onMessage.removeListener(receive);port.onDisconnect.removeListener(disconnected);
   try{port.disconnect();}catch{}
   error?reject(error):resolve(value);
  };
  const receive=value=>finish(null,value);
  const disconnected=()=>finish(Error(runtime.lastError?.message||'Native host disconnected'));
  port.onMessage.addListener(receive);port.onDisconnect.addListener(disconnected);
  try{port.postMessage(message);}catch(error){finish(error);}
 });
}
export function createNativeUpdateController(browser,{now=Date.now,request=m=>nativeUpdateRequest(browser.runtime,m),activate=()=>{}}={}){
 const manifest=browser.runtime.getManifest?.()||{};
 let checking,installing;
 const eligible=async()=>Boolean(manifest.key&&manifest.permissions?.includes('nativeMessaging')&&(await browser.runtime.getPlatformInfo()).os==='mac');
 async function status(){
  if(!await eligible())return {supported:false};
  const stored=(await browser.storage.local.get(UPDATE_STATE_KEY))[UPDATE_STATE_KEY];
  return stored?.runningVersion===manifest.version?stored:{supported:true,runningVersion:manifest.version};
 }
 async function save(state){
  const value={...state,runningVersion:manifest.version};
  await browser.storage.local.set({[UPDATE_STATE_KEY]:value});
  return value;
 }
 async function check(force=false){
  if(installing)return installing.catch(()=>status());
  if(checking)return checking;
  checking=(async()=>{
   const previous=await status();
   if(!previous.supported||!force&&previous.checkedAt!=null&&now()-previous.checkedAt<INTERVAL)return previous;
   try{
    const reply=await request({command:'checkUpdate'});
    if(reply?.protocolVersion!=='1'||reply.error)throw Error('Update host unavailable');
    const availableVersion=newer(reply.availableVersion,manifest.version)?reply.availableVersion:undefined;
    return await save({supported:true,checkedAt:now(),...(availableVersion?{availableVersion}:{}),...(previous.dismissedVersion?{dismissedVersion:previous.dismissedVersion}:{})});
   }catch{
    return await save({...previous,checkedAt:now(),error:'check',updating:false});
   }
  })();
  try{return await checking;}finally{checking=null;}
 }
 async function install(targetVersion){
  if(installing)throw Error('An update is already running');
  installing=(async()=>{
   if(checking)await checking;
   const previous=await status();
   if(!previous.supported||!newer(targetVersion,manifest.version)||targetVersion!==previous.availableVersion)throw Error('Check for updates again');
   await save({...previous,updating:true,error:null});
   try{
    const reply=await request({command:'installUpdate',targetVersion});
    if(reply?.protocolVersion!=='1'||reply.error||!(reply.installedVersion===targetVersion||newer(reply.installedVersion,targetVersion)))throw Error('Update failed');
    const state=await save({supported:true,checkedAt:now()});
    activate();
    return state;
   }catch(error){
    await save({...previous,updating:false,error:'install'});
    throw error;
   }
  })();
  try{return await installing;}finally{installing=null;}
 }
 async function dismiss(version){
  if(checking)await checking;
  if(installing)return status();
  const state=await status();
  return version&&version===state.availableVersion?save({...state,dismissedVersion:version}):state;
 }
 return {status,check,install,dismiss,isInstalling:()=>Boolean(installing)};
}
