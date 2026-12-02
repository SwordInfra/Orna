import {initLocale,t} from './i18n.mjs';
import {fetchRelease,fetchTree} from './browser-release.mjs';
import {readInstallRecord,authorizeDirectory,storedDirectory,rememberDirectory,updateDirectory} from './browser-directory-update.mjs';
import {BROWSER_UPDATE_INTENT} from './browser-update-controller.mjs';
const api=chrome, el=id=>document.getElementById(id);
await initLocale(document,api,()=>{});
const message=el('update-message'),button=el('update-authorize'),cancel=el('update-cancel'),progress=el('update-progress');
const options={mode:'readwrite'};
let pending,record,handle,busy=false,committed=false;
const say=(key,...args)=>message.textContent=t(key,...args);
const send=type=>api.runtime.sendMessage({namespace:'orna-native-update',type,version:pending.target});
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function readPending(){
 const tab=await api.tabs.getCurrent();
 for(let i=0;i<30;i++){
  const intent=(await api.storage.local.get(BROWSER_UPDATE_INTENT))[BROWSER_UPDATE_INTENT];
  if(intent?.tabId===tab?.id&&Number.isFinite(intent.startedAt)&&Date.now()-intent.startedAt<30*60*1000)return intent;
  await pause(100);
 }
 throw Error('No approved update');
}
function explain(){
 button.hidden=false;button.disabled=false;cancel.hidden=false;
 if(!handle){
  button.textContent=t('选择安装目录');
  say('请选择安装 Orna 时使用的原始目录。');
 }else{
  button.textContent=t('授权并更新');
  say('请允许 Orna 写入已关联的安装目录。');
 }
}
async function run(root){
 if(busy)return;
 busy=true;button.hidden=true;cancel.hidden=true;progress.hidden=false;
 window.onbeforeunload=event=>{event.preventDefault();event.returnValue='';};
 try{
  await navigator.locks.request('orna-browser-directory-update',{ifAvailable:true},async lock=>{
   if(!lock)throw Error('Another update is running');
   const offer=await fetchRelease();
   if(offer.version!==pending.target||offer.sha256!==pending.sha256)throw Error('Release changed; check again');
   say('正在验证更新文件…');
   const [oldTree,newTree]=await Promise.all([fetchTree(record.release),fetchTree(offer)]);
   if(record.token!==pending.token||record.release.version!==pending.from)throw Error('Installation changed');
   // Persist the handle after validation but before any payload write.
   // The handle must survive even if the browser activates immediately.
   await updateDirectory(root,{record,oldTree,newTree,target:offer,onVerified:()=>rememberDirectory(record.token,root),onProgress:(n,total)=>{
    progress.max=total;progress.value=n;say('正在更新文件 {0}/{1}…',n,total);
   }});
   committed=true;
  });
  window.onbeforeunload=null;
  say('正在重新启动 Orna…');
  const reply=await send('browser-finish');
  if(!reply?.ok)throw Error('Activation not confirmed');
 }catch(error){
  console.error('Orna browser update failed',error);
  window.onbeforeunload=null;
  if(committed){
   // A completed receipt is sufficient for background recovery on restart.
   say('更新文件已写入，请在扩展页面重新加载 Orna。');
  }else{
   say('更新失败，请重试。');
   try{await send('browser-cancel');}catch{}
   cancel.hidden=false;cancel.textContent=t('关闭');
  }
 }finally{busy=false;progress.hidden=true;}
}
button.addEventListener('click',async()=>{
 if(busy)return;
 // Do not await network or IndexedDB operations before invoking the picker.
 button.disabled=true;
 try{
  const root=await authorizeDirectory({handle});
  await run(root);
 }catch(error){
  console.error(error);
  explain();say('未授权，请完成授权后继续。');
 }
});
cancel.addEventListener('click',async()=>{
 if(busy)return;
 try{if(pending&&!committed)await send('browser-cancel');}catch{}
 try{await api.tabs.remove((await api.tabs.getCurrent()).id);}catch{window.close();}
});
try{
 pending=await readPending();record=await readInstallRecord(api);
 if(!record||record.token!==pending.token||record.release.version!==pending.from||api.runtime.getManifest().version!==pending.from)throw Error('Invalid installation');
 el('update-version').textContent=pending.from+' → '+pending.target;
 handle=await storedDirectory(record.token).catch(()=>null);
 if(handle&&await handle.queryPermission(options)==='granted')await run(handle);
 else explain();
}catch(error){console.error(error);say('无法检查更新，请重试。');cancel.hidden=false;}
