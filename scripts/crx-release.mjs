import {createHash} from 'node:crypto';
import {readFile,writeFile,appendFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {releaseDecision} from './release-version.mjs';
import {NOTE_MAX_BYTES,normalizeNote} from '../src/release-notes.mjs';

export const CRX_BASE='https://assets.swordlab.dev/orna/crx/';
const BUCKET='swordlab-downloads',POINTER='orna/crx/update.xml';
const MAX=64*1024*1024;
const downloadCache='no-store';
const validVersion=v=>typeof v==='string'&&/^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){2}$/.test(v)&&v.split('.').every(x=>Number(x)<=65535);
const validID=id=>typeof id==='string'&&/^[a-p]{32}$/.test(id);
const validHash=h=>typeof h==='string'&&/^[a-f0-9]{64}$/.test(h);
export const PROFILE_NAMES=['edge','chrome'].map(browser=>({browser,key:'orna/crx/profiles/Orna-'+browser+'.mobileconfig'}));
export function releaseMetadata({id,version,sha256,size}){
 if(!validID(id)||!validVersion(version)||!validHash(sha256)||!Number.isSafeInteger(size)||size<=0||size>MAX)throw Error('Invalid CRX release metadata');
 const key='orna/crx/releases/'+sha256+'/Orna-'+version+'.crx';
 return {id,version,sha256,size,key,url:CRX_BASE+'releases/'+sha256+'/Orna-'+version+'.crx'};
}
export function updateXML(release){
 const r=releaseMetadata(release);
 return '<?xml version="1.0" encoding="UTF-8"?>\n<gupdate xmlns="http://www.google.com/update2/response" protocol="2.0"><app appid="'+r.id+'"><updatecheck codebase="'+r.url+'" version="'+r.version+'"/></app></gupdate>\n';
}
// Accept only our exact single-app update format. No external URLs, DTDs or
// ambiguous XML. This is also the production release monotonicity guard.
export function parseUpdateXML(xml,pinnedID){
 if(!validID(pinnedID)||typeof xml!=='string'||xml.length>4096)throw Error('Invalid update XML');
 const match=/^<\?xml version="1\.0" encoding="UTF-8"\?>\s*<gupdate xmlns="http:\/\/www\.google\.com\/update2\/response" protocol="2\.0"><app appid="([a-p]{32})"><updatecheck codebase="(https:\/\/assets\.swordlab\.dev\/orna\/crx\/releases\/([a-f0-9]{64})\/Orna-([0-9.]+)\.crx)" version="([0-9.]+)"\/><\/app><\/gupdate>\s*$/.exec(xml);
 if(!match||match[1]!==pinnedID||match[4]!==match[5]||!validVersion(match[5]))throw Error('Invalid CRX update XML or identity');
 return {id:match[1],version:match[5],sha256:match[3],key:'orna/crx/releases/'+match[3]+'/Orna-'+match[5]+'.crx',url:match[2]};
}
function checkCurrent(release,current){
 if(current&&current.id!==release.id)throw Error('Refusing to change CRX signing identity');
 const decision=releaseDecision(release.version,current?.version??null);
 if(decision==='stale')throw Error('Refusing to downgrade CRX release');
 if(decision==='skip'&&current.sha256!==release.sha256)throw Error('Refusing to replace an immutable version');
 return decision;
}
const noteKey=version=>'orna/crx/notes/'+version+'.json';
const isNoteKey=key=>/^orna\/crx\/notes\/[0-9.]+\.json$/.test(key);
export function buildReleaseNote(source,version,previousVersion,publishedAt){
 const note=normalizeNote({version:source?.version,locales:source?.locales,previousVersion,publishedAt},version);
 if(!note)throw Error('Invalid or missing release notes for '+version);
 return note;
}
async function loadReleaseNote(version,previousVersion){
 let source;
 try{source=JSON.parse(await readFile(new URL('../release-notes/'+version+'.json',import.meta.url),'utf8'));}
 catch{throw Error('Missing or invalid release notes for '+version);}
 return buildReleaseNote(source,version,previousVersion,new Date().toISOString().slice(0,10));
}
export async function publishCRX({release,archive,profiles,notes,previousVersion=null,feed,current,put,verifyPublic}){
 const r=releaseMetadata(release),previous=await current();
 const decision=checkCurrent(r,previous);
 if(decision==='skip')return decision;
 if(PROFILE_NAMES.some(p=>!profiles?.[p.browser]))throw Error('Missing production browser profile');
 if(!notes)throw Error('Missing production release notes');
 if((previous?.version??null)!==previousVersion)throw Error('Release predecessor changed');
 const artifact={key:r.key,file:archive,contentType:'application/x-chrome-extension',cacheControl:downloadCache,contentDisposition:'attachment; filename=Orna-'+r.version+'.crx'};
 await put(artifact);await verifyPublic(artifact);
 for(const p of PROFILE_NAMES){
  const item={key:p.key,file:profiles[p.browser],contentType:'application/x-apple-aspen-config',cacheControl:'no-store',contentDisposition:'attachment; filename=Orna-'+p.browser+'.mobileconfig'};
  await put(item);await verifyPublic(item);
 }
 const note={key:noteKey(r.version),file:notes,contentType:'application/json',cacheControl:'no-store',contentDisposition:'attachment; filename=Orna-'+r.version+'-notes.json'};
 await put(note);await verifyPublic(note);
 const beforePointer=await current();
 if(JSON.stringify(beforePointer)!==JSON.stringify(previous))throw Error('CRX update pointer changed during publication');
 const pointer={key:POINTER,file:feed,contentType:'text/xml',cacheControl:'no-store',contentDisposition:'attachment; filename=Orna-'+r.version+'.xml'};
 await put(pointer);await verifyPublic(pointer);
 return decision;
}
const publicURL=key=>'https://assets.swordlab.dev/'+key;
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
// Follow only the expected one-hop R2 redirect, never a caller-supplied
// destination. Keep presigned bearer URLs out of public CI logs.
export async function requestPublic(key,{account=process.env.CLOUDFLARE_ACCOUNT_ID,fetcher=fetch}={}){
 const opts={redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(30000)};
 let response;
 try{response=await fetcher(publicURL(key),opts);}catch{throw Error('Public CRX request failed');}
 if(key===POINTER){
  if(response.status>=300&&response.status<400)throw Error('Unexpected update XML redirect');
  return response;
 }
 if(response.status===404||response.status>=400)return response;
 if(response.status!==307)throw Error('Expected signed R2 redirect');
 let dest;
 try{dest=new URL(response.headers.get('location'));}catch{throw Error('Invalid R2 redirect');}
 const params=dest.searchParams;
 if(!/^[a-f0-9]{32}$/.test(account||'')||dest.origin!=='https://'+account+'.r2.cloudflarestorage.com'||dest.username||dest.password||dest.hash||dest.pathname!=='/'+BUCKET+'/'+key||params.get('X-Amz-Expires')!=='600'||params.get('X-Amz-Algorithm')!=='AWS4-HMAC-SHA256'||!params.get('X-Amz-Credential')||!params.get('X-Amz-Date')||params.get('X-Amz-SignedHeaders')!=='host'||!validHash(params.get('X-Amz-Signature')))throw Error('Invalid R2 redirect');
 try{return await fetcher(dest.href,{...opts,redirect:'error'});}catch{throw Error('Signed R2 download failed');}
}
// Installation profiles and versioned notes are private; the asset route
// deliberately returns 403. Read the exact fixed profile key using the existing
// release token's R2 object access. Do not weaken the public access boundary or
// send release credentials to the public origin.
export async function requestReleaseObject(key,{account=process.env.CLOUDFLARE_ACCOUNT_ID,token=process.env.CLOUDFLARE_API_TOKEN,fetcher=fetch}={}){
 if(!PROFILE_NAMES.some(p=>p.key===key)&&!isNoteKey(key))return requestPublic(key,{account,fetcher});
 if(!/^[a-f0-9]{32}$/.test(account||'')||!token)throw Error('Missing private CRX metadata credentials');
 const url='https://api.cloudflare.com/client/v4/accounts/'+account+'/r2/buckets/'+BUCKET+'/objects/'+key;
 try{return await fetcher(url,{headers:{Authorization:'Bearer '+token},redirect:'error',cache:'no-store',signal:AbortSignal.timeout(30000)});}
 catch{throw Error('Private CRX metadata request failed');}
}
async function bounded(response,max){
 if(!response.ok)throw Error('Public CRX endpoint HTTP '+response.status);
 const declared=Number(response.headers.get('content-length'));
 if(declared>max)throw Error('Public artifact too large');
 const reader=response.body.getReader(),chunks=[];let length=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>max)throw Error('Public artifact too large');chunks.push(value);}}
 finally{await reader.cancel().catch(()=>{});}
 return Buffer.concat(chunks);
}
async function currentPointer(id){
 const {CLOUDFLARE_API_TOKEN:token,CLOUDFLARE_ACCOUNT_ID:account}=process.env;
 if(!token||!account)throw Error('Missing Cloudflare release credentials');
 const url=new URL('https://api.cloudflare.com/client/v4/accounts/'+encodeURIComponent(account)+'/r2/buckets/'+BUCKET+'/objects');
 url.searchParams.set('prefix',POINTER);url.searchParams.set('include','httpMetadata');
 const response=await fetch(url,{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(30000)});
 if(!response.ok)throw Error('Could not inspect CRX pointer metadata');
 const data=await response.json();
 if(data.success!==true||!Array.isArray(data.result))throw Error('Invalid R2 metadata');
 const item=data.result.find(x=>x.key===POINTER);
 if(!item)return null;
 const version=/^attachment; filename=Orna-([0-9.]+)\.xml$/.exec(item.http_metadata?.contentDisposition??'')?.[1];
 if(!validVersion(version)||!Number.isSafeInteger(item.size)||item.size<=0||item.size>4096)throw Error('Invalid R2 CRX pointer');
 const publicResponse=await requestPublic(POINTER);
 const current=parseUpdateXML((await bounded(publicResponse,4096)).toString(),id);
 if(current.version!==version)throw Error('Public and R2 update pointers disagree');
 return current;
}
async function main(){
 const id=process.env.ORNA_CRX_EXTENSION_ID;
 if(!validID(id)||!process.env.ORNA_CRX_PUBLIC_KEY)throw Error('Missing pinned CRX production identity');
 const {version}=JSON.parse(await readFile(new URL('../manifest.json',import.meta.url),'utf8'));
 if(!validVersion(version))throw Error('Invalid manifest version');
 const current=()=>currentPointer(id);
 const previous=await current();
 const decision=releaseDecision(version,previous?.version??null);
 if(decision==='stale')throw Error('Refusing CRX downgrade');
 const [command,dir]=process.argv.slice(2);
 if(command==='--check'){
  if(decision==='publish')await loadReleaseNote(version,previous?.version??null);
  if(process.env.GITHUB_OUTPUT)await appendFile(process.env.GITHUB_OUTPUT,'publish='+String(decision==='publish')+'\n');
  console.log('CRX release:',previous?.version??'none','candidate:',version,'decision:',decision);
  return;
 }
 if(command!=='--publish'||!dir)throw Error('Expected --check or --publish DIRECTORY');
 const archive=join(dir,'Orna-'+version+'.crx');
 execFileSync('python3',['scripts/crx_package.py','verify',archive,version],{stdio:'inherit'});
 execFileSync('python3',['scripts/crx_package.py','verify-profiles',dir],{stdio:'inherit'});
 const bytes=await readFile(archive),release=releaseMetadata({id,version,sha256:sha(bytes),size:bytes.length});
 if(checkCurrent(release,previous)==='skip')return;
 const note=await loadReleaseNote(version,previous?.version??null);
 const feed=join(dir,'update.xml');
 await writeFile(feed,updateXML(release));
 const notes=join(dir,'release-notes.json');
 await writeFile(notes,JSON.stringify(note));
 const profiles=Object.fromEntries(PROFILE_NAMES.map(p=>[p.browser,join(dir,'Orna-'+p.browser+'.mobileconfig')]));
 const verifyPublic=async item=>{
  const expected=await readFile(item.file),response=await requestReleaseObject(item.key);
  if(!response.ok)throw Error('CRX artifact endpoint HTTP '+response.status+': '+item.key);
  if(!PROFILE_NAMES.some(p=>p.key===item.key)&&!isNoteKey(item.key)&&response.headers.get('content-type')?.split(';')[0]!==item.contentType)throw Error('Invalid public CRX artifact MIME: '+item.key);
  if(!expected.equals(await bounded(response,expected.length)))throw Error('Public CRX artifact content mismatch: '+item.key);
 };
 const put=async object=>{
  // Content-addressed CRX objects can be reused but never replaced with
  // different bytes. Profiles are deterministic per signing identity.
  if(object.key!==POINTER){
   const existing=await requestReleaseObject(object.key);
   if(existing.status!==404){
    const expected=await readFile(object.file);
    if(!existing.ok)throw Error('CRX artifact inspection HTTP '+existing.status+': '+object.key);
    // A failed release may have staged notes before committing update.xml.
    // Only that unpublished candidate may replace its staged note (e.g. a
    // retry on a later UTC day). Published versions remain immutable.
    const actual=await bounded(existing,isNoteKey(object.key)?NOTE_MAX_BYTES:expected.length);
    if(expected.equals(actual))return;
    if(!isNoteKey(object.key)||JSON.stringify(await current())!==JSON.stringify(previous))throw Error('Immutable CRX artifact conflict: '+object.key);
   }
  }
  execFileSync('npx',['--yes','wrangler@4.169.1','r2','object','put',BUCKET+'/'+object.key,'--remote','--file',object.file,
   '--content-type',object.contentType,'--cache-control',object.cacheControl,'--content-disposition',object.contentDisposition],{stdio:'inherit'});
 };
 const result=await publishCRX({release,archive,profiles,notes,previousVersion:previous?.version??null,feed,current,put,verifyPublic});
 if((await current())?.version!==version)throw Error('CRX update pointer did not commit');
 console.log('CRX release:',version,id,result);
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))await main();
