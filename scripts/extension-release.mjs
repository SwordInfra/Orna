import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { appendFile, readFile, stat, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseDecision } from './release-version.mjs';

const pointer='orna/extension/update.json';
const bucket='swordlab-downloads';
const maxSize=536870912;
function validVersion(version) {
  return typeof version==='string' && /^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){2}$/.test(version)
    && version.split('.').every(n=>Number(n)<=65535);
}
export function extensionRelease(version,sha256,size) {
  if(!validVersion(version)||!/^[a-f0-9]{64}$/.test(sha256)||!Number.isSafeInteger(size)||size<=0||size>maxSize)
    throw Error('Invalid extension release metadata');
  return {kind:'extension',version,sha256,size};
}
export function signedExtensionUpdate(release,pem,pinned) {
  if(release.kind!=='extension') throw Error('Wrong release kind');
  const payload=Buffer.from(JSON.stringify(extensionRelease(release.version,release.sha256,release.size)));
  const key=createPrivateKey(pem);
  if(key.asymmetricKeyType!=='ed25519'||createPublicKey(key).export({format:'der',type:'spki'}).subarray(-32).toString('base64')!==pinned.trim())
    throw Error('Update signing key does not match pinned public key');
  return {payload:payload.toString('base64'),signature:sign(null,payload,key).toString('base64')};
}
export function publishedExtensionVersion(response) {
  if(response?.success!==true||!Array.isArray(response.result)) throw Error('Could not list R2 extension metadata');
  const object=response.result.find(item=>item.key===pointer);
  if(!object) return null;
  const version=/^attachment; filename=Orna-Extension-([0-9.]+)\.json$/.exec(object.http_metadata?.contentDisposition??'')?.[1];
  if(!validVersion(version)||!Number.isSafeInteger(object.size)||object.size<=0||object.size>16384)
    throw Error('Invalid published extension metadata');
  return version;
}
export async function publishExtension({release,archive,feed,current,put}) {
  const {version,sha256}=extensionRelease(release.version,release.sha256,release.size);
  if(release.kind!=='extension') throw Error('Wrong release kind');
  const decision=releaseDecision(version,current);
  if(decision==='stale') throw Error('Refusing to downgrade published extension');
  if(decision==='skip') return decision;
  const name='Orna-Extension-'+version;
  await put({key:'orna/extension/releases/'+sha256+'/'+name+'.zip',file:archive,
    contentType:'application/zip',cacheControl:'public, max-age=31536000, immutable',contentDisposition:'attachment; filename='+name+'.zip'});
  // A single signed pointer is authoritative; there is no separate latest.zip to race.
  await put({key:pointer,file:feed,contentType:'application/json',cacheControl:'no-store',contentDisposition:'attachment; filename='+name+'.json'});
  return decision;
}
async function currentVersion(){
  const {CLOUDFLARE_API_TOKEN:token,CLOUDFLARE_ACCOUNT_ID:account}=process.env;
  if(!token||!account) throw Error('Missing Cloudflare release credentials');
  const url=new URL('https://api.cloudflare.com/client/v4/accounts/'+encodeURIComponent(account)+'/r2/buckets/'+bucket+'/objects');
  url.searchParams.set('prefix',pointer);
  url.searchParams.set('include','httpMetadata');
  const response=await fetch(url,{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(30000)});
  if(!response.ok) throw Error('R2 extension metadata request failed: HTTP '+response.status);
  return publishedExtensionVersion(await response.json());
}
async function main(){
  const {version}=JSON.parse(await readFile(new URL('../manifest.json',import.meta.url),'utf8'));
  if(!validVersion(version)) throw Error('Invalid extension version');
  const current=await currentVersion();
  const decision=releaseDecision(version,current);
  console.log('Extension release:',current??'none','candidate:',version,'decision:',decision);
  if(decision==='stale') throw Error('Refusing to downgrade published extension');
  const [command,archive,feed]=process.argv.slice(2);
  if(command==='--check'){
    if(process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT,'publish='+String(decision==='publish')+'\n');
    return;
  }
  if(command!=='--publish') throw Error('Expected --check or --publish ZIP FEED');
  if(decision==='skip') return;
  if(!archive||!feed||basename(archive)!=='Orna-Extension-'+version+'.zip'||!process.env.ORNA_UPDATE_SIGNING_KEY)
    throw Error('Missing extension release inputs');
  // Verify the archive's manifest and version before signing it.
  execFileSync('python3',['scripts/build-extension-zip.py','--verify',archive,version],{stdio:'inherit'});
  const hash=createHash('sha256');
  for await(const chunk of createReadStream(archive)) hash.update(chunk);
  const release=extensionRelease(version,hash.digest('hex'),(await stat(archive)).size);
  const pinned=await readFile(new URL('../installer/macos/update-public-key.txt',import.meta.url),'utf8');
  await writeFile(feed,JSON.stringify(signedExtensionUpdate(release,process.env.ORNA_UPDATE_SIGNING_KEY,pinned)));
  await publishExtension({release,archive,feed,current,put:async object=>{
    execFileSync('npx',['--yes','wrangler@4.169.1','r2','object','put',bucket+'/'+object.key,'--remote','--file',object.file,
      '--content-type',object.contentType,'--cache-control',object.cacheControl,'--content-disposition',object.contentDisposition],{stdio:'inherit'});
  }});
  if(await currentVersion()!==version) throw Error('Published extension version does not match manifest');
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)) await main();
