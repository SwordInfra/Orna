// A local, per-installation receipt distinguishes web-installed Orna from
// native distribution and independently installed copies of the same version.
import {validVersion, supportsRelease, validatePath, fileHandle, writeVerified} from './browser-release.mjs';
import {browserKind} from './browser/identity.mjs';
export const INSTALL_RECORD='orna-browser-install.json';
const enc=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true});
const equal=(a,b)=>a?.length===b?.length&&a.every((v,i)=>v===b[i]);
export function validateInstallRecord(value){
 const r=value?.release;
 if(value?.schema!==1||typeof value.token!=='string'||!(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/).test(value.token)||r?.kind!=='extension'||!supportsRelease(r.version)||!(/^[a-f0-9]{64}$/).test(r.sha256)||!Number.isSafeInteger(r.size)||r.size<=0||r.size>64*1024*1024)return null;
 return {schema:1,token:value.token,release:{kind:'extension',version:r.version,sha256:r.sha256,size:r.size}};
}
export async function readInstallRecord(api,fetcher=fetch){
 try{
  if(!api.runtime.getManifest().key)return null;
  const response=await fetcher(api.runtime.getURL(INSTALL_RECORD),{cache:'no-store',redirect:'error'});
  if(!response.ok)return null;
  return validateInstallRecord(await response.json());
 }catch{return null;}
}
export async function browserUpdateRecord(api,{fetcher=fetch,userAgent=globalThis.navigator?.userAgent||''}={}){
 try{
  if(browserKind(userAgent)!=='edge'||(await api.runtime.getPlatformInfo()).os!=='mac')return null;
  return await readInstallRecord(api,fetcher);
 }catch{return null;}
}
export async function authorizeDirectory({handle,picker=options=>showDirectoryPicker(options)}={}){
 // requestPermission and the picker need an explicit click in a visible
 // extension page. The caller invokes this directly from the event handler.
 const root=handle||await picker({mode:'readwrite'});
 if(await root.queryPermission({mode:'readwrite'})!=='granted'&&await root.requestPermission({mode:'readwrite'})!=='granted')throw Error('Directory permission denied');
 return root;
}
async function readBytes(root,path){
 const file=path===INSTALL_RECORD?await root.getFileHandle(path):await fileHandle(root,path,false);
 return new Uint8Array(await (await file.getFile()).arrayBuffer());
}
async function writeReceipt(root,value){
 const data=enc.encode(JSON.stringify(value)),file=await root.getFileHandle(INSTALL_RECORD,{create:true}),writer=await file.createWritable();
 try{await writer.write(data);await writer.close();}
 catch(error){await writer.abort().catch(()=>{});throw error;}
 if(!equal(await readBytes(root,INSTALL_RECORD),data))throw Error('Installation receipt verification failed');
}
async function remove(root,path){
 validatePath(path);const parts=path.split('/'),name=parts.pop();let dir=root;
 for(const part of parts)dir=await dir.getDirectoryHandle(part);
 await dir.removeEntry(name);
}
function sameRecord(a,b){
 return a&&b&&a.token===b.token&&a.release.version===b.release.version&&a.release.sha256===b.release.sha256&&a.release.size===b.release.size;
}
async function verifyExisting(root,record,tree){
 let selected;
 try{selected=validateInstallRecord(JSON.parse(decoder.decode(await readBytes(root,INSTALL_RECORD))));}catch{}
 if(!sameRecord(selected,record))throw Error('Select the original Orna installation folder');
 const remaining=new Set(tree.keys());
 async function walk(dir,prefix=''){
  for await(const [name,entry] of dir.entries()){
   // Chromium's own generated metadata is not part of the release.
   if(!prefix&&name==='_metadata'&&entry.kind==='directory')continue;
   const path=prefix+name;
   if(path===INSTALL_RECORD&&entry.kind==='file')continue;
   if(entry.kind==='directory'){
    if(![...tree.keys()].some(p=>p.startsWith(path+'/')))throw Error('Unexpected installation directory');
    await walk(entry,path+'/');
   }else{
    validatePath(path);
    if(!remaining.delete(path)||!equal(await readBytes(root,path),tree.get(path)))throw Error('Installation files differ from the original release');
   }
  }
 }
 await walk(root);
 if(remaining.size)throw Error('Installation files are missing');
}
// Both trees have already passed the signed ZIP verifier. Only known release
// files may be replaced or removed. On a recoverable error restore prior bytes.
// FSA provides per-file commits, not an atomic directory swap.
export async function updateDirectory(root,{record,oldTree,newTree,target,onVerified=async()=>{},onProgress=()=>{}}){
 if(!validateInstallRecord(record)||!validVersion(target?.version)||!newTree.has('manifest.json')||!newTree.has('installed-version.json'))throw Error('Invalid installation or release');
 await verifyExisting(root,record,oldTree);
 await onVerified();
 const attempted=new Set();let receiptAttempted=false,completed=0;
 const write=async path=>{attempted.add(path);await writeVerified(root,path,newTree.get(path));onProgress(++completed,newTree.size);};
 try{
  for(const path of newTree.keys()){
   if(path==='manifest.json'||path==='installed-version.json')continue;
   if(equal(oldTree.get(path),newTree.get(path))){onProgress(++completed,newTree.size);continue;}
   await write(path);
  }
  for(const path of oldTree.keys())if(!newTree.has(path)){attempted.add(path);await remove(root,path);}
  await write('manifest.json');
  await write('installed-version.json');
  receiptAttempted=true;
  await writeReceipt(root,{...record,release:target});
 }catch(error){
  const failures=[];
  for(const path of [...attempted].reverse()){
   try{
    if(oldTree.has(path))await writeVerified(root,path,oldTree.get(path));
    else await remove(root,path);
   }catch(e){if(e?.name!=='NotFoundError')failures.push(e);}
  }
  if(receiptAttempted)try{await writeReceipt(root,record);}catch(e){failures.push(e);}
  if(failures.length)throw Error('Update interrupted and rollback incomplete; keep the folder and restore the previous signed release.',{cause:error});
  throw error;
 }
}
const DB='orna-install-directory',STORE='handles',KEY='installation';
async function transaction(mode,apply){
 const db=await new Promise((resolve,reject)=>{
  const request=indexedDB.open(DB,1);
  request.onupgradeneeded=()=>request.result.createObjectStore(STORE);
  request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
 });
 try{
  return await new Promise((resolve,reject)=>{
   const tx=db.transaction(STORE,mode),request=apply(tx.objectStore(STORE));let value;
   request.onsuccess=()=>{value=request.result;};
   tx.oncomplete=()=>resolve(value);tx.onabort=()=>reject(tx.error);tx.onerror=()=>reject(tx.error);
  });
 }finally{db.close();}
}
export async function storedDirectory(token){
 const stored=await transaction('readonly',store=>store.get(KEY));
 return stored?.token===token?stored.handle:null;
}
export const rememberDirectory=(token,handle)=>transaction('readwrite',store=>store.put({token,handle},KEY));
