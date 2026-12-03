// CI-only isolated fixture staging. Never sign with or read the production CRX key.
import {readFile,writeFile} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
const bucket='swordlab-downloads';
const version=v=>typeof v==='string'&&/^\d{1,5}(?:\.\d{1,5}){2}$/.test(v)&&v.split('.').every(x=>Number(x)<=65535);
const compareVersions=(a,b)=>{const x=a.split('.').map(Number),y=b.split('.').map(Number);for(let i=0;i<3;i++)if(x[i]!==y[i])return x[i]-y[i];return 0;};
const accountID=v=>typeof v==='string'&&/^[a-f0-9]{32}$/.test(v);
export function fixtureSpec(meta){
 const match=/^https:\/\/assets\.swordlab\.dev\/(orna\/crx-ci\/[a-f0-9]{32}\/)$/ .exec(meta.url);
 if(!match||!accountID(meta.r2Account)||!/^[a-p]{32}$/.test(meta.id)||!['edge','chrome'].includes(meta.browser)||!Array.isArray(meta.versions)||meta.versions.length!==3||!meta.versions.every(version)||meta.versions.some((v,i)=>i>0&&compareVersions(meta.versions[i-1],v)>=0))throw Error('Invalid CI fixture identity');
 const installUrl='https://swordlab.dev/products/orna/download/ci/'+match[1].split('/')[2]+'/';
 if(meta.installUrl!==installUrl)throw Error('Invalid CI install origin');
 return {...meta,prefix:match[1],installUrl};
}
export const fixtureFiles=spec=>[...spec.versions.map(v=>'Orna-'+v+'.crx'),'Orna-'+spec.browser+'.mobileconfig','update.xml','install.json'];
export function updateXml(spec,v){
 if(!spec.versions.includes(v))throw Error('Invalid fixture version');
 return '<?xml version="1.0" encoding="UTF-8"?><gupdate xmlns="http://www.google.com/update2/response" protocol="2.0"><app appid="'+spec.id+'"><updatecheck codebase="'+spec.url+'Orna-'+v+'.crx" version="'+v+'"/></app></gupdate>';
}
export function installDescriptor(spec,v){
 if(!spec.versions.includes(v))throw Error('Invalid fixture install version');
 return {initial:v,browser:spec.browser};
}
const mime=name=>name.endsWith('.crx')?'application/x-chrome-extension':name.endsWith('.mobileconfig')?'application/x-apple-aspen-config':name==='update.xml'?'text/xml':'application/json';
function scopedEnv(){
 const token=process.env.ORNA_CRX_CI_R2_WRITE_TOKEN,account=process.env.CLOUDFLARE_ACCOUNT_ID;
 if(!token||!accountID(account))throw Error('CI fixture R2 write credential is unavailable');
 // Pass only the explicitly authorized token to Wrangler; do not inherit any
 // production CRX signing secret or other GitHub credentials.
 const {PATH,HOME,TMPDIR,TEMP,TMP,SystemRoot,USERPROFILE,APPDATA,LOCALAPPDATA,ComSpec,PATHEXT,SystemDrive}=process.env;
 return {PATH,HOME,TMPDIR:TEMP||TMPDIR||TMP,SystemRoot,USERPROFILE,APPDATA,LOCALAPPDATA,ComSpec,PATHEXT,SystemDrive,CLOUDFLARE_API_TOKEN:token,CLOUDFLARE_ACCOUNT_ID:account,CI:'true'};
}
function mutate(spec,name,command,args=[]){
 if(!fixtureFiles(spec).includes(name))throw Error('Invalid fixture object');
 const win=process.platform==='win32';
 const cli=win?process.env.ORNA_CRX_CI_WRANGLER_JS:null;
 if(win&&!cli)throw Error('Pinned Windows Wrangler entry point required');
 try{execFileSync(win?process.execPath:'npx',[...(win?[cli]:['--yes','wrangler@4.169.1']),'r2','object',command,bucket+'/'+spec.prefix+name,'--remote',...args],{env:scopedEnv(),stdio:['ignore','pipe','pipe'],timeout:120000});}
 catch{throw Error('R2 fixture '+command+' failed: '+name);}
}
function put(spec,name,file){
 mutate(spec,name,'put',['--file',file,'--content-type',mime(name),'--cache-control','no-store','--content-disposition','attachment; filename='+name]);
}
export async function verifyDownload(spec,name,expected,fetcher=fetch){
 if(!fixtureFiles(spec).includes(name)||!(/\.(crx|mobileconfig)$/.test(name)))throw Error('Invalid signed fixture');
 const options={redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(30000)};
 const first=await fetcher(spec.url+name,options);
 if(first.status!==307)throw Error('Expected signed fixture redirect, got HTTP '+first.status);
 let dest;try{dest=new URL(first.headers.get('location'));}catch{throw Error('Invalid signed fixture redirect');}
 const p=dest.searchParams;
 if(dest.origin!=='https://'+spec.r2Account+'.r2.cloudflarestorage.com'||dest.pathname!=='/'+bucket+'/'+spec.prefix+name||dest.username||dest.password||dest.hash||p.get('X-Amz-Expires')!=='600'||p.get('X-Amz-Algorithm')!=='AWS4-HMAC-SHA256'||p.get('X-Amz-SignedHeaders')!=='host'||!p.get('X-Amz-Credential')||!p.get('X-Amz-Date')||!/^[a-f0-9]{64}$/.test(p.get('X-Amz-Signature')||''))throw Error('Invalid signed fixture redirect');
 let response;try{response=await fetcher(dest.href,{...options,redirect:'error'});}catch{throw Error('Signed fixture R2 download failed');}
 assert.equal(response.status,200,'R2 fixture download status');
 assert.equal(response.headers.get('content-type')?.split(';')[0],mime(name));
 assert.equal(response.headers.get('content-disposition'),'attachment; filename='+name);
 const declared=response.headers.get('content-length');
 if(declared!==null&&Number(declared)!==expected.length)throw Error('R2 fixture content length mismatch');
 const chunks=[];let length=0;const reader=response.body.getReader();
 try{for(;;){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>expected.length)throw Error('R2 fixture exceeds expected length');chunks.push(value);}}finally{await reader.cancel().catch(()=>{});}
 const bytes=Buffer.concat(chunks);
 assert.ok(bytes.equals(expected),'R2 fixture content mismatch');
 return bytes;
}
async function load(root){return fixtureSpec(JSON.parse(await readFile(join(root,'metadata.json'),'utf8')));}
export async function offerUpdate(root,v){
 const spec=await load(root);
 const path=join(root,'update.xml');await writeFile(path,updateXml(spec,v));put(spec,'update.xml',path);
 const response=await fetch(spec.url+'update.xml',{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(30000)});
 assert.equal(response.status,200);assert.equal(await response.text(),updateXml(spec,v));
}
export async function publishInstallLink(root,v){
 const spec=await load(root);
 const file=join(root,'install.json');await writeFile(file,JSON.stringify(installDescriptor(spec,v)));put(spec,'install.json',file);
 const response=await fetch(spec.installUrl,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(30000)});
 assert.equal(response.status,200,'Deploy the unified Worker fixture route before native acceptance');
 assert.ok((await response.text()).includes('href="'+spec.url+'Orna-'+v+'.crx"'),'Unexpected fixture install link');
}
export async function assertOfferedVersion(root,v){
 const spec=await load(root);
 const response=await fetch(spec.url+'update.xml',{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(30000)});
 assert.equal(response.status,200);assert.equal(await response.text(),updateXml(spec,v));
}
async function stage(root){
 const spec=await load(root);
 if(process.env.CLOUDFLARE_ACCOUNT_ID!==spec.r2Account)throw Error('Fixture R2 account mismatch');
 for(const name of fixtureFiles(spec).slice(0,spec.versions.length+1))put(spec,name,join(root,name));
 await offerUpdate(root,spec.versions[0]);
 await publishInstallLink(root,spec.versions[0]);
 for(const name of fixtureFiles(spec).slice(0,spec.versions.length+1)){
  const bytes=await verifyDownload(spec,name,await readFile(join(root,name)));
  if(name.endsWith('.mobileconfig'))await writeFile(join(root,'test.mobileconfig'),bytes);
 }
 console.log('Real Worker/R2 signed download preflight passed');
}
async function cleanup(root){
 const spec=await load(root);let failures=0;
 for(const name of fixtureFiles(spec)){try{mutate(spec,name,'delete');}catch{failures++;}}
 if(failures)throw Error('CI fixture cleanup incomplete ('+failures+' objects)');
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const [cmd,root]=process.argv.slice(2);
 try{if(cmd==='stage')await stage(root);else if(cmd==='cleanup')await cleanup(root);else throw Error('Expected stage or cleanup');}
 catch(e){console.error(e.message);process.exitCode=1;}
}
