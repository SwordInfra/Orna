// CI-only isolated fixture staging. Never sign with or read the production CRX key.
import {readFile,writeFile} from 'node:fs/promises';
import {execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';
const bucket='swordlab-downloads';
const version=v=>typeof v==='string'&&/^\d{1,5}(?:\.\d{1,5}){2}$/.test(v)&&v.split('.').every(x=>Number(x)<=65535);
const versionCompare=(a,b)=>{const x=a.split('.').map(Number),y=b.split('.').map(Number);for(let i=0;i<3;i++)if(x[i]!==y[i])return x[i]-y[i];return 0;};
const accountID=v=>typeof v==='string'&&/^[a-f0-9]{32}$/.test(v);
export function fixtureSpec(meta){
 const match=/^https:\/\/assets\.swordlab\.dev\/(orna\/crx-ci\/[a-f0-9]{32}\/)$/ .exec(meta.url);
 if(!match||!accountID(meta.r2Account)||!/^[a-p]{32}$/.test(meta.id)||!['edge','chrome'].includes(meta.browser)||!Array.isArray(meta.versions)||meta.versions.length!==6||!meta.versions.every(version)||meta.versions.some((v,i)=>i>0&&versionCompare(v,meta.versions[i-1])<=0))throw Error('Invalid CI fixture identity');
 const installUrl='https://swordlab.dev/products/orna/download/ci/'+match[1].split('/')[2]+'/';
 if(meta.installUrl!==installUrl)throw Error('Invalid CI install origin');
 return {...meta,prefix:match[1],installUrl};
}
export const fixtureFiles=spec=>[...spec.versions.map(v=>'Orna-'+v+'.crx'),'Orna-'+spec.browser+'.mobileconfig','update.xml','install.json'];
export function updateXml(spec,v){
 if(!spec.versions.includes(v))throw Error('Invalid fixture version');
 return '<?xml version="1.0" encoding="UTF-8"?><gupdate xmlns="http://www.google.com/update2/response" protocol="2.0"><app appid="'+spec.id+'"><updatecheck codebase="'+spec.url+'Orna-'+v+'.crx" version="'+v+'"/></app></gupdate>';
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
const runCLI=promisify(execFile);
function mutate(spec,name,command,args=[]){
 if(!fixtureFiles(spec).includes(name))throw Error('Invalid fixture object');
 const cli=process.env.ORNA_CRX_CI_WRANGLER_JS;
 if(process.platform==='win32'&&!cli)throw Error('Pinned Windows Wrangler entry point required');
 const params=['r2','object',command,bucket+'/'+spec.prefix+name,'--remote',...args];
 const options={env:scopedEnv(),timeout:120000};
 if(cli)return runCLI(process.execPath,[cli,...params],options);
 // Keep one-off npx installs serialized on Linux to avoid racing the npm cache.
 execFileSync('npx',['--yes','wrangler@4.169.1',...params],{...options,stdio:['ignore','pipe','pipe']});
}
// PUT of the same fixed test object and bytes is idempotent even if the
// previous process timed out after the server committed the upload.
// Wrangler failures are not always structured. Retry opaque failures
// within a strict bound, but stop on known permanent errors. Never emit
// its raw stdout/stderr (which can contain credentials or signed URLs).
function mutationFailure(error){
 const output=[error?.stderr,error?.stdout,error?.message].map(x=>String(x??'')).join('\n');
 const status=Number(/\b(?:HTTP(?:\s+status)?|status(?:\s+code)?|statusCode)\s*[:=]?\s*([45]\d{2})\b/i.exec(output)?.[1]);
 if(status>=400&&status<=599)return {reason:'HTTP '+status,retry:transientStatus(status)};
 const code=error?.code;
 if(code==='ENOENT'||code==='EACCES'||code==='ENOSPC')return {reason:code,retry:false};
 if(retryableCodes.has(code))return {reason:code,retry:true};
 if(/\b(?:authentication error|invalid api token|not authorized|unauthorized|forbidden)\b/i.test(output))return {reason:'authorization rejected',retry:false};
 const exit=error?.status??code;
 return {reason:Number.isInteger(exit)?'CLI exit '+exit:'unclassified CLI failure',retry:true};
}
export async function putFixtureObject(spec,name,file,{execute=mutate,pause=delay}={}){
 if(!fixtureFiles(spec).includes(name))throw Error('Invalid fixture object');
 const args=['--file',file,'--content-type',mime(name),'--cache-control','no-store','--content-disposition','attachment; filename='+name];
 for(let attempt=1;attempt<=3;attempt++){
  try{await execute(spec,name,'put',args);return;}
  catch(error){
   const {reason,retry}=mutationFailure(error);
   if(!retry)throw Error('R2 fixture put failed: '+name+' ('+reason+')');
   if(attempt===3)throw Error('R2 fixture put failed: '+name+' after 3 attempts ('+reason+')');
   console.warn('R2 fixture put '+name+' ('+reason+'); retry '+(attempt+1)+'/3');
   await pause(1000*attempt);
  }
 }
}
// Only retry transient transport failures, not signature/redirect/byte or
// authorization errors. Labels contain only a fixed operation or fixture filename.
const retryableCodes=new Set(['UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT','UND_ERR_SOCKET','ECONNRESET','ECONNREFUSED','ETIMEDOUT','EAI_AGAIN','EPIPE']);
const transientStatus=status=>[408,429,500,502,503,504].includes(status);
class FixtureHTTPError extends Error{
 constructor(status){super('Transient fixture HTTP '+status);this.status=status;}
}
function transient(error){
 return error instanceof FixtureHTTPError||error?.name==='TimeoutError'||retryableCodes.has(error?.cause?.code)||retryableCodes.has(error?.code);
}
export async function retryFixtureTransport(label,operation,{pause=delay}={}){
 for(let attempt=1;attempt<=3;attempt++){
  try{return await operation();}
  catch(error){
   if(!transient(error))throw error;
   // Do not log URLs, signed query strings, or raw exception details.
   const reason=error instanceof FixtureHTTPError?'HTTP '+error.status:(error?.cause?.code||error?.code||error?.name||'transport');
   if(attempt===3)throw Error(label+' failed after 3 attempts ('+reason+')');
   console.warn(label+' transient '+reason+'; retry '+(attempt+1)+'/3');
   await pause(1000*attempt);
  }
 }
}
async function checkedFetch(fetcher,url,options){
 const response=await fetcher(url,options);
 if(transientStatus(response.status)){
  await response.body?.cancel().catch(()=>{});
  throw new FixtureHTTPError(response.status);
 }
 return response;
}
export async function verifyDownload(spec,name,expected,fetcher=fetch,retryOptions){
 return retryFixtureTransport('Verify signed fixture '+name,()=>verifyDownloadOnce(spec,name,expected,fetcher),retryOptions);
}
async function verifyDownloadOnce(spec,name,expected,fetcher){
 if(!fixtureFiles(spec).includes(name)||!(/\.(crx|mobileconfig)$/.test(name)))throw Error('Invalid signed fixture');
 const options={redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(30000)};
 const first=await checkedFetch(fetcher,spec.url+name,options);
 if(first.status!==307)throw Error('Expected signed fixture redirect, got HTTP '+first.status);
 let dest;try{dest=new URL(first.headers.get('location'));}catch{throw Error('Invalid signed fixture redirect');}
 const p=dest.searchParams;
 if(dest.origin!=='https://'+spec.r2Account+'.r2.cloudflarestorage.com'||dest.pathname!=='/'+bucket+'/'+spec.prefix+name||dest.username||dest.password||dest.hash||p.get('X-Amz-Expires')!=='600'||p.get('X-Amz-Algorithm')!=='AWS4-HMAC-SHA256'||p.get('X-Amz-SignedHeaders')!=='host'||!p.get('X-Amz-Credential')||!p.get('X-Amz-Date')||!/^[a-f0-9]{64}$/.test(p.get('X-Amz-Signature')||''))throw Error('Invalid signed fixture redirect');
 const response=await checkedFetch(fetcher,dest.href,{...options,redirect:'error',signal:AbortSignal.timeout(30000)});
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
 const path=join(root,'update.xml');await writeFile(path,updateXml(spec,v));await putFixtureObject(spec,'update.xml',path);
 await retryFixtureTransport('Verify fixture update XML',async()=>{
  const response=await checkedFetch(fetch,spec.url+'update.xml',{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(30000)});
  assert.equal(response.status,200);assert.equal(await response.text(),updateXml(spec,v));
 });
}
// Drain all in-flight operations before surfacing a failure. Cleanup must
// never race a late PUT, and a failed batch must not publish the next XML.
export async function forEachFixture(names,operation){
 for(let i=0;i<names.length;i+=3){
  const results=await Promise.allSettled(names.slice(i,i+3).map(async name=>operation(name)));
  const failed=results.find(result=>result.status==='rejected');
  if(failed)throw failed.reason;
 }
}
async function stage(root){
 const spec=await load(root);
 if(process.env.CLOUDFLARE_ACCOUNT_ID!==spec.r2Account)throw Error('Fixture R2 account mismatch');
 const downloads=fixtureFiles(spec).filter(name=>/\.(crx|mobileconfig)$/.test(name));
 await forEachFixture(downloads,name=>putFixtureObject(spec,name,join(root,name)));
 await offerUpdate(root,spec.versions[0]);
 const file=join(root,'install.json');await writeFile(file,JSON.stringify({initial:spec.versions[0],browser:spec.browser}));await putFixtureObject(spec,'install.json',file);
 await retryFixtureTransport('Verify fixture installation page',async()=>{
  const response=await checkedFetch(fetch,spec.installUrl,{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(30000)});
  assert.equal(response.status,200,'Deploy the unified Worker fixture route before native acceptance');
  assert.ok((await response.text()).includes('id="install"'));
 });
 await forEachFixture(downloads,async name=>{
  const bytes=await verifyDownload(spec,name,await readFile(join(root,name)));
  if(name.endsWith('.mobileconfig'))await writeFile(join(root,'test.mobileconfig'),bytes);
 });
 console.log('Real Worker/R2 signed download preflight passed');
}
// Deleting a fixed disposable object is idempotent. Wrangler does not expose
// structured transport status; retry each failed deletion at most twice,
// never broaden the prefix and still fail the gate if any object cannot be removed.
export async function cleanupFixtureObjects(meta,remove,{pause=delay}={}){
 const spec=fixtureSpec(meta),failures=[];
 await forEachFixture(fixtureFiles(spec),async name=>{
  for(let attempt=1;attempt<=3;attempt++){
   try{await remove(name);break;}
   catch{
    if(attempt===3){failures.push(name);break;}
    console.warn('Retry fixture delete '+name+' ('+(attempt+1)+'/3)');
    await pause(1000*attempt);
   }
  }
 });
 if(failures.length)throw Error('CI fixture cleanup incomplete: '+failures.join(', '));
}
async function cleanup(root){
 const spec=await load(root);
 if(process.env.CLOUDFLARE_ACCOUNT_ID!==spec.r2Account)throw Error('Fixture R2 account mismatch');
 await cleanupFixtureObjects(spec,name=>mutate(spec,name,'delete'));
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const [cmd,root]=process.argv.slice(2);
 try{if(cmd==='stage')await stage(root);else if(cmd==='cleanup')await cleanup(root);else throw Error('Expected stage or cleanup');}
 catch(e){console.error(e.message);process.exitCode=1;}
}
