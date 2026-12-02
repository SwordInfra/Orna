// Experimental signed tree format. Nothing is written before all entries and
// the manifest are verified. The public key comes from the installed code,
// never from the downloaded envelope.
const decoder=new TextDecoder('utf-8',{fatal:true});
const encode=new TextEncoder();
const from64=value=>Uint8Array.from(atob(value),c=>c.charCodeAt(0));
const digest=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
const top=new Set(['manifest.json','installed-version.json','installation-token.txt','fixture.html','files.mjs','page.mjs','package.mjs','fixture-config.mjs','version.mjs','full-page.mjs']);
export function validatePath(path){
 if(typeof path!=='string'||path.length>512||!path||path.split('/').some(part=>!part||part.length>255||! /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part)||part.endsWith('.')||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)))throw Error('Invalid path: '+path);
 if(!top.has(path)&&! /^(src|vendor|_locales)\//.test(path))throw Error('Unexpected path: '+path);
 return path;
}
export async function verifyPackage(envelope,publicKey,{version,identity}){
 if(typeof envelope?.metadata!=='string'||envelope.metadata.length>1000000||!Array.isArray(envelope.files)||envelope.files.length>2000)throw Error('Invalid package');
 const key=await crypto.subtle.importKey('spki',from64(publicKey),{name:'Ed25519'},false,['verify']);
 if(!await crypto.subtle.verify('Ed25519',key,from64(envelope.signature),encode.encode(envelope.metadata)))throw Error('Invalid signature');
 const meta=JSON.parse(envelope.metadata);
 if(meta.version!==version||!Array.isArray(meta.files)||meta.files.length!==envelope.files.length)throw Error('Invalid version or file list');
 const seen=new Set(),directories=new Map(),tree=new Map();let total=0;
 for(let i=0;i<meta.files.length;i++){
  const {path,size,sha256}=meta.files[i];
  validatePath(path);
  const normalized=path.toLowerCase();
  if(seen.has(normalized))throw Error('Duplicate path');
  for(const other of seen)if(other.startsWith(normalized+'/')||normalized.startsWith(other+'/'))throw Error('File/directory collision');
  seen.add(normalized);
  const parts=path.split('/');
  for(let depth=1;depth<parts.length;depth++){
   const prefix=parts.slice(0,depth).join('/'),folded=prefix.toLowerCase();
   if(directories.has(folded)&&directories.get(folded)!==prefix)throw Error('Duplicate directory alias');
   directories.set(folded,prefix);
  }
  const item=envelope.files[i];
  if(!Number.isSafeInteger(size)||size<0||size>16*1024*1024||typeof item?.data!=='string'||item.data.length!==Math.ceil(size/3)*4||item.path!==path||!/^[a-f0-9]{64}$/.test(sha256))throw Error('Invalid size or entry');
  if((total+=size)>64*1024*1024)throw Error('Package too large');
  const bytes=from64(item.data);
  if(bytes.length!==size||await digest(bytes)!==sha256)throw Error('Invalid digest or size: '+path);
  tree.set(path,bytes);
 }
 const manifest=JSON.parse(decoder.decode(tree.get('manifest.json')));
 const marker=JSON.parse(decoder.decode(tree.get('installed-version.json')));
 if(manifest.version!==version||marker.version!==version)throw Error('Invalid manifest version');
 if(manifest.key!==identity)throw Error('Invalid identity');
 if(manifest.permissions?.includes('nativeMessaging'))throw Error('Native host forbidden');
 return tree;
}
async function fileHandle(root,path,create){
 validatePath(path);
 const names=path.split('/'),file=names.pop();
 let dir=root;
 for(const part of names)dir=await dir.getDirectoryHandle(part,{create});
 return dir.getFileHandle(file,{create});
}
export async function readTree(root,paths){
 const result=new Map();
 for(const path of paths)result.set(path,new Uint8Array(await (await (await fileHandle(root,path,false)).getFile()).arrayBuffer()));
 return result;
}
const same=(a,b)=>a&&b&&a.length===b.length&&a.every((v,i)=>v===b[i]);
export async function writeTree(root,tree,{before=new Map(),onWrite=()=>{},concurrency=1}={}){
 if(!Number.isSafeInteger(concurrency)||concurrency<1||concurrency>32)throw Error('Invalid concurrency');
 const last=['manifest.json','installed-version.json'];
 let writes=0,bytes=0;
 async function write(path){
  const data=tree.get(path);
  if(same(before.get(path),data))return;
  const writer=await (await fileHandle(root,path,true)).createWritable();
  try{await writer.write(data);await writer.close();}
  catch(error){await writer.abort().catch(()=>{});throw error;}
  writes++;bytes+=data.byteLength;
  await onWrite(path,writes);
 }
 const paths=[...tree.keys()].filter(p=>!last.includes(p));
 for(let i=0;i<paths.length;i+=concurrency){
  const outcomes=await Promise.allSettled(paths.slice(i,i+concurrency).map(write));
  const failed=outcomes.find(x=>x.status==='rejected');if(failed)throw failed.reason;
 }
 for(const path of last)if(tree.has(path))await write(path);
 return {writes,bytes};
}
export async function removeStale(root,before,next){
 for(const path of before.keys()){
  if(next.has(path))continue;
  validatePath(path);
  const parts=path.split('/'),name=parts.pop();let dir=root;
  for(const part of parts)dir=await dir.getDirectoryHandle(part);
  await dir.removeEntry(name);
 }
}
export async function verifyDisk(root,tree){
 const disk=await readTree(root,tree.keys());
 for(const [path,bytes] of tree)if(!same(bytes,disk.get(path)))throw Error('Disk verification failed: '+path);
 return disk;
}
