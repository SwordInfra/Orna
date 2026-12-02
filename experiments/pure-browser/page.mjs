import {mode,readFile,writeFile,saveHandle,loadHandle,installFixture,assertOwned} from './files.mjs';
const extension=location.protocol==='chrome-extension:';
const status=document.querySelector('#status'), result=document.querySelector('#result');
let handle;
const run=(label,fn)=>async()=>{
  status.textContent=label;result.textContent='';
  try{result.textContent=JSON.stringify(await fn());status.textContent='ok';}
  catch(e){result.textContent=JSON.stringify({name:e.name,message:e.message});status.textContent='error';}
};
const button=(id,fn)=>document.getElementById(id).addEventListener('click',fn);
const token=extension?await (await fetch(chrome.runtime.getURL('installation-token.txt'))).text():null;
button('select',run('selecting',async()=>{
  handle=await showDirectoryPicker({mode:'readwrite'});
  const permission=await handle.queryPermission(mode);
  if(permission!=='granted')throw Error('Write permission '+permission);
  if(extension){
    await assertOwned(handle,token);
  }else{
    // All bytes come from the web origin. The harness never writes the
    // installed extension tree.
    const files=await (await fetch('/payload.json')).json();
    await installFixture(handle,files);
  }
  await saveHandle(handle);
  return {name:handle.name,permission,version:JSON.parse(await readFile(handle,'manifest.json')).version};
}));
button('authorize',run('authorizing',async()=>{
  // Read the stored handle in advance so permission requests are made
  // directly from the user activation, not a long asynchronous task.
  if(!handle)throw Error('No stored handle');
  return {permission:await handle.requestPermission(mode)};
}));
button('inspect',run('inspecting',async()=>{
  handle=await loadHandle();
  if(!handle)return {stored:false};
  const permission=await handle.queryPermission(mode);
  return {stored:true,permission,version:permission==='granted'?JSON.parse(await readFile(handle,'manifest.json')).version:null};
}));
button('update',run('updating',async()=>{
  if(!extension||!handle)throw Error('No selected extension directory');
  if(await handle.queryPermission(mode)!=='granted')throw Error('Permission required');
  await assertOwned(handle,token);
  const manifest=JSON.parse(await readFile(handle,'manifest.json'));
  if(manifest.version!=='0.0.1')throw Error('Unexpected fixture version');
  await writeFile(handle,'version.mjs','export default "v2";\n');
  manifest.version='0.0.2';
  await writeFile(handle,'manifest.json',JSON.stringify(manifest));
  return {diskVersion:manifest.version,runtimeVersion:chrome.runtime.getManifest().version};
}));
button('reload',()=>{if(extension)chrome.runtime.reload();});
if(extension){
  const {default:code}=await import('./version.mjs');
  await chrome.storage.local.set({probeRecord:(await chrome.storage.local.get('probeRecord')).probeRecord??'retained'});
  window.runtimeInfo={version:chrome.runtime.getManifest().version,id:chrome.runtime.id,code,record:(await chrome.storage.local.get('probeRecord')).probeRecord};
}
handle=await loadHandle();
window.handleReady=true;
status.textContent='ready';
