import {mode,readFile,saveHandle,loadHandle,assertOwned} from './files.mjs';
import {verifyPackage,writeTree,verifyDisk,removeStale} from './package.mjs';
import config from './fixture-config.mjs';
const extension=location.protocol==='chrome-extension:';
const status=document.querySelector('#status'),result=document.querySelector('#result');
let handle=await loadHandle();
const token=extension?await (await fetch(chrome.runtime.getURL('installation-token.txt'))).text():null;
const bundle=async version=>verifyPackage(await (await fetch(config.origin+'/bundle/'+version,{cache:'no-store'})).json(),config.publicKey,{version,identity:config.identity});
const run=(id,task)=>document.getElementById(id).addEventListener('click',async()=>{
 status.textContent=id;result.textContent='';
 try{result.textContent=JSON.stringify(await task());status.textContent='ok';}
 catch(e){result.textContent=JSON.stringify({name:e.name,message:e.message});status.textContent='error';}
});
run('select',async()=>{
 const selected=await showDirectoryPicker(mode);
 const permission=await selected.queryPermission(mode);
 if(permission!=='granted')throw Error('Write permission '+permission);
 if(extension)await assertOwned(selected,token);
 else{
  for await(const _ of selected.values())throw Error('Select an empty directory');
  const tree=await bundle(config.from);
  await writeTree(selected,tree,{concurrency:24});
  await verifyDisk(selected,tree);
 }
 handle=selected;await saveHandle(handle);
 return {permission,version:JSON.parse(await readFile(handle,'manifest.json')).version};
});
run('inspect',async()=>{
 handle=await loadHandle();
 if(!handle)return {stored:false};
 return {stored:true,permission:await handle.queryPermission(mode)};
});
run('authorize',async()=>{
 if(!handle)throw Error('No stored handle');
 return {permission:await handle.requestPermission(mode)};
});
run('update',async()=>{
 if(!extension||!handle)throw Error('No selected directory');
 if(await handle.queryPermission(mode)!=='granted')throw Error('Permission required');
 await assertOwned(handle,token);
 const before=await bundle(config.from),next=await bundle(config.to);
 await verifyDisk(handle,before);
 if(chrome.runtime.getManifest().version!==config.from)throw Error('Unexpected runtime');
 // Not an atomic production transaction. Write activation marker only after
 // other changes, then verify every file and explicitly activate the runtime.
 const staged=new Map(next);staged.delete('installed-version.json');
 const stats=await writeTree(handle,staged,{before,concurrency:12});
 await removeStale(handle,before,next);
 await verifyDisk(handle,staged);
 // The existing Orna watcher can now safely activate the verified tree.
 await writeTree(handle,new Map([['installed-version.json',next.get('installed-version.json')]]),{before});
 return {...stats,from:config.from,to:config.to};
});
document.getElementById('reload').addEventListener('click',()=>{if(extension)chrome.runtime.reload();});
window.handleReady=true;
status.textContent='ready';
