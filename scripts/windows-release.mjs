import {readFile,appendFile,stat,writeFile} from 'node:fs/promises';
import {createHash,createPrivateKey,createPublicKey,sign} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {basename,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {releaseDecision} from './release-version.mjs';
const pointer='orna/windows/latest.exe',bucket='swordlab-downloads';
export function windowsVersion(response){
  if(response?.success!==true||!Array.isArray(response.result))throw Error('Invalid R2 listing');
  const item=response.result.find(x=>x.key===pointer);
  if(!item)return null;
  const version=/^attachment; filename=Orna-Installer-(?:Windows-)?(\d+\.\d+\.\d+)\.exe$/.exec(item.http_metadata?.contentDisposition??'')?.[1];
  if(!version||!Number.isSafeInteger(item.size)||item.size<=0)throw Error('Invalid Windows release metadata');
  releaseDecision(version,null);return version;
}
export function signedWindows(version,sha256,size,pem,pinned){
  if(!/^\d{1,5}(\.\d{1,5}){2}$/.test(version)||version.split('.').some(x=>Number(x)>65535)||!/^([a-f0-9]{64})$/.test(sha256)||!Number.isSafeInteger(size)||size<=0||size>536870912)throw Error('Invalid Windows release');
  const key=createPrivateKey(pem);
  if(key.asymmetricKeyType!=='ed25519'||createPublicKey(key).export({format:'der',type:'spki'}).subarray(-32).toString('base64')!==pinned.trim())throw Error('Signing key mismatch');
  const payload=Buffer.from(JSON.stringify({kind:'windows-installer',version,sha256,size}));
  return {payload:payload.toString('base64'),signature:sign(null,payload,key).toString('base64')};
}
async function main(){
  const {CLOUDFLARE_API_TOKEN:token,CLOUDFLARE_ACCOUNT_ID:account,GITHUB_OUTPUT:output,ORNA_UPDATE_SIGNING_KEY:pem}=process.env;
  if(!token||!account)throw Error('Missing R2 credentials');
  const version=(await readFile(new URL('../installer/windows/version.txt',import.meta.url),'utf8')).trim();
  const url=new URL('https://api.cloudflare.com/client/v4/accounts/'+encodeURIComponent(account)+'/r2/buckets/'+bucket+'/objects');
  url.searchParams.set('prefix',pointer);url.searchParams.set('include','httpMetadata');
  const response=await fetch(url,{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(30000)});
  if(!response.ok)throw Error('R2 listing failed: '+response.status);
  const decision=releaseDecision(version,windowsVersion(await response.json()));
  if(decision==='stale')throw Error('Refusing Windows release downgrade');
  if(output)await appendFile(output,'publish='+String(decision==='publish')+'\n');
  if(process.argv[2]==='--check'||decision==='skip')return;
  const [mode,file,feed]=process.argv.slice(2);
  if(mode!=='--publish'||!pem||!feed||basename(file)!=='Orna-Installer-Windows-'+version+'.exe')throw Error('Missing release inputs');
  const hash=createHash('sha256');for await(const chunk of createReadStream(file))hash.update(chunk);
  const digest=hash.digest('hex');
  if((await readFile(file+'.sha256','utf8')).trim()!==digest+'  '+basename(file))throw Error('CI artifact checksum mismatch');
  const pinned=await readFile(new URL('../installer/macos/update-public-key.txt',import.meta.url),'utf8');
  await writeFile(feed,JSON.stringify(signedWindows(version,digest,(await stat(file)).size,pem,pinned)));
  const put=(key,path,type,cache,disposition)=>{
    const result=spawnSync('npx',['--yes','wrangler@4.169.1','r2','object','put',bucket+'/'+key,'--remote','--file',path,'--content-type',type,'--cache-control',cache,'--content-disposition',disposition],{stdio:'inherit'});
    if(result.status!==0)throw Error('Upload failed: '+key);
  };
  // Installed clients derive the immutable URL from signed metadata.
  // Keep that protocol stable while changing the downloadable filename.
  const immutable='orna/windows/releases/'+digest+'/Orna-Installer-'+version+'.exe';
  put(immutable,file,'application/octet-stream','public, max-age=31536000, immutable','attachment; filename='+basename(file));
  put(immutable+'.sha256',file+'.sha256','text/plain','public, max-age=31536000, immutable','attachment; filename='+basename(file)+'.sha256');
  put('orna/windows/update.json',feed,'application/json','no-store','inline');
  put(pointer,file,'application/octet-stream','no-store','attachment; filename='+basename(file));
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))await main();
