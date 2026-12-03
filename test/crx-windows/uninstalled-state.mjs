// A removed extension may leave bookkeeping in Chromium's preference store.
// A package, installation metadata or a visible extension card is not allowed.
import {readFile,readdir} from 'node:fs/promises';
import {join} from 'node:path';

const installKeys=['manifest','path','state','disable_reasons','delayed_install_info','location'];
function plainObject(value){
 return !!value&&typeof value==='object'&&!Array.isArray(value);
}
export async function readUninstalledState(profileDir,id){
 if(typeof id!=='string'||!(/^[a-p]{32}$/).test(id))throw Error('Invalid disposable extension identity');
 const profile=join(profileDir,'Default');
 let directories;
 try{directories=await readdir(join(profile,'Extensions',id));}
 catch(e){if(e.code!=='ENOENT')throw e;directories=[];}
 const preferences={};
 for(const name of ['Preferences','Secure Preferences']){
  const prefs=JSON.parse(await readFile(join(profile,name),'utf8'));
  if(!plainObject(prefs))throw Error('Invalid '+name+' JSON');
  const settings=prefs.extensions?.settings;
  if(settings!==undefined&&!plainObject(settings))throw Error('Invalid extension settings in '+name);
  const present=settings!==undefined&&Object.hasOwn(settings,id);
  const entry=present?settings[id]:{};
  if(!plainObject(entry))throw Error('Invalid extension entry in '+name);
  const keys=Object.keys(entry).sort();
  preferences[name]={present,keys,installationKeys:keys.filter(k=>installKeys.includes(k))};
 }
 return {directories,preferences};
}
export function uninstalledStateConfirmed(state){
 return Array.isArray(state?.directories)&&state.directories.length===0&&
  ['Preferences','Secure Preferences'].every(name=>{
   const entry=state.preferences?.[name];
   return typeof entry?.present==='boolean'&&Array.isArray(entry.keys)&&
    Array.isArray(entry.installationKeys)&&entry.installationKeys.length===0&&
    !entry.keys.some(k=>installKeys.includes(k));
  });
}
export function extensionListStatus(aria,title){
 const ready=/- heading "Extensions" \[level=1\]/.test(aria)&&
  /Installed extensions/.test(aria)&&/Explore new extensions/.test(aria);
 return {ready,present:typeof title==='string'&&title.length>0&&aria.includes(title)};
}

// The browser's removal toast may arrive before its original list view
// updates. Observe an independently loaded browser-owned page instead;
// a fresh list still containing the extension is not a successful removal.
export async function observeFreshExtensionList({open,read,close,record,title}){
 const page=await open();
 try{
  const aria=await read(page);
  const status=extensionListStatus(aria,title);
  await record(aria,status);
  if(!status.ready)throw Error('fresh extension list not hydrated');
  return status.present;
 }finally{await close(page);}
}
