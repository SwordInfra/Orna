import {newer} from './installed-update.mjs';
import {UPDATE_STATE_KEY} from './native-update.mjs';
import {fetchRelease} from './browser-release.mjs';
import {browserUpdateRecord} from './browser-directory-update.mjs';
export const BROWSER_UPDATE_INTENT='ornaBrowserUpdateIntent';
const PAGE='src/browser-update.html', INTERVAL=30*60*1000;
export function createBrowserUpdateController(api,{record=()=>browserUpdateRecord(api),fetchOffer=()=>fetchRelease(),now=Date.now,resume}={}){
 const manifest=api.runtime.getManifest?.()||{},storage=api.storage.local;
 let checking,installing;
 const runningVersion=manifest.version;
 const read=async key=>(await storage.get(key))[key];
 async function save(state){
  const value=Object.fromEntries(Object.entries({...state,channel:'browser',runningVersion}).filter(([,v])=>v!==undefined));
  await storage.set({[UPDATE_STATE_KEY]:value});return value;
 }
 async function intent(){
  const pending=await read(BROWSER_UPDATE_INTENT);
  if(!pending)return null;
  if(pending.from!==runningVersion||!newer(pending.target,runningVersion)||!Number.isFinite(pending.startedAt)||now()-pending.startedAt>INTERVAL){
   await storage.remove(BROWSER_UPDATE_INTENT);return null;
  }
  if(Number.isInteger(pending.tabId)){
   try{if((await api.tabs.get(pending.tabId))?.url===api.runtime.getURL(PAGE))return pending;}catch{}
   await resume?.cancel(pending.resume);
   await storage.remove(BROWSER_UPDATE_INTENT);return null;
  }
  // The update page may begin loading while tabs.create is still resolving.
  return pending;
 }
 async function status(){
  const receipt=await record();
  if(!receipt)return {supported:false};
  const state=await read(UPDATE_STATE_KEY);
  const current=state?.runningVersion===runningVersion&&state.channel==='browser'?state:{supported:true,channel:'browser',runningVersion};
  if(current.updating&&!await intent())return save({...current,updating:false,error:'install'});
  return current;
 }
 async function check(force=false){
  if(installing)return installing;
  if(checking)return checking;
  checking=(async()=>{
   const previous=await status();
   if(!previous.supported||previous.updating||previous.restarting||!force&&previous.checkedAt!=null&&now()-previous.checkedAt<INTERVAL)return previous;
   try{
    const offer=await fetchOffer(),availableVersion=newer(offer.version,runningVersion)?offer.version:undefined;
    return save({supported:true,checkedAt:now(),availableVersion,dismissedVersion:previous.dismissedVersion});
   }catch{return save({...previous,error:'check',checkedAt:now()});}
  })();
  try{return await checking;}finally{checking=null;}
 }
 async function install(version,sender){
  if(installing)throw Error('Update already running');
  installing=(async()=>{
   if(checking)await checking;
   const previous=await status(),receipt=await record();
   if(!previous.supported||!receipt||receipt.release.version!==runningVersion||!newer(version,runningVersion)||previous.availableVersion!==version)throw Error('Check for updates again');
   const existing=await intent();
   if(existing&&Number.isInteger(existing.tabId)){
    await api.tabs.update(existing.tabId,{active:true});return previous;
   }
   const offer=await fetchOffer();
   if(offer.version!==version)throw Error('Check for updates again');
   const restoration=await resume?.prepare(version,sender);
   const pending={from:runningVersion,target:version,sha256:offer.sha256,token:receipt.token,startedAt:now(),resume:restoration};
   try{
    await storage.set({[BROWSER_UPDATE_INTENT]:pending});
    const state=await save({...previous,updating:true,error:null});
    const tab=await api.tabs.create({url:api.runtime.getURL(PAGE),active:true});
    if(!Number.isInteger(tab?.id))throw Error('Update page unavailable');
    await storage.set({[BROWSER_UPDATE_INTENT]:{...pending,tabId:tab.id}});
    return state;
   }catch(error){
    await storage.remove(BROWSER_UPDATE_INTENT);await resume?.cancel(restoration);
    await save({...previous,updating:false,error:'install'});throw error;
   }
  })();
  try{return await installing;}finally{installing=null;}
 }
 async function approved(sender,target){
  const pending=await intent();
  if(!pending||sender?.url!==api.runtime.getURL(PAGE)||!Number.isInteger(pending.tabId)||sender.tab?.id!==pending.tabId||pending.target!==target)throw Error('No approved update');
  return pending;
 }
 async function finish(target,sender){
  const pending=await approved(sender,target),receipt=await record();
  if(receipt?.token!==pending.token||receipt.release.version!==target||receipt.release.sha256!==pending.sha256)throw Error('Update is not committed');
  await save({supported:true,restarting:true,targetVersion:target,checkedAt:now()});
  await storage.remove(BROWSER_UPDATE_INTENT);
  try{await api.tabs.remove(pending.tabId);}catch{}
  api.runtime.reload();
  return {ok:true};
 }
 async function cancel(target,sender){
  const pending=await approved(sender,target);
  await storage.remove(BROWSER_UPDATE_INTENT);await resume?.cancel(pending.resume);
  return save({...await status(),updating:false,error:null});
 }
 async function dismiss(version){
  if(checking)await checking;
  const state=await status();
  return version&&version===state.availableVersion?save({...state,dismissedVersion:version}):state;
 }
 return {status,check,install,dismiss,finish,cancel,hasActiveIntent:async()=>Boolean(await intent()),isInstalling:()=>Boolean(installing)};
}
