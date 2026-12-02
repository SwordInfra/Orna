// Shared by the loopback web page and the unpacked extension page. No Node,
// Native Messaging, private browser API or OS process is used here.
export const mode={mode:'readwrite'};
export async function writeFile(dir,name,text){
  if(!/^[a-zA-Z0-9._-]+$/.test(name)||name==='.'||name==='..')throw Error('Invalid fixture file name');
  const file=await dir.getFileHandle(name,{create:true});
  const writer=await file.createWritable();
  try{await writer.write(text);await writer.close();}
  catch(error){await writer.abort().catch(()=>{});throw error;}
}
export async function readFile(dir,name){
  return (await (await dir.getFileHandle(name)).getFile()).text();
}
function database(){
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open('orna-pure-browser-experiment',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('handles');
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(req.error);
  });
}
export async function saveHandle(handle){
  const db=await database();
  try{await new Promise((resolve,reject)=>{
    const tx=db.transaction('handles','readwrite');
    tx.objectStore('handles').put(handle,'directory');
    tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error);
  });}finally{db.close();}
}
export async function loadHandle(){
  const db=await database();
  try{return await new Promise((resolve,reject)=>{
    const req=db.transaction('handles').objectStore('handles').get('directory');
    req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
  });}finally{db.close();}
}
export async function installFixture(dir,files){
  // Never write into a nonempty arbitrary user directory.
  for await(const _ of dir.values())throw Error('Select an empty directory');
  for(const [name,contents] of Object.entries(files)){
    if(name!=='manifest.json')await writeFile(dir,name,contents);
  }
  await writeFile(dir,'manifest.json',files['manifest.json']);
}
export async function assertOwned(dir,expected,identity=chrome.runtime.getManifest().key){
  if(typeof expected!=='string'||!expected)throw Error('Missing installation identity');
  let token,manifest;
  try{
    token=await readFile(dir,'installation-token.txt');
    manifest=JSON.parse(await readFile(dir,'manifest.json'));
  }catch{throw Error('Wrong installation directory');}
  if(token!==expected)throw Error('Wrong installation directory');
  if(manifest.key!==identity)throw Error('Wrong extension identity');
}
