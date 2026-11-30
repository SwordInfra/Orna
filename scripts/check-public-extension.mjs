import {createPublicKey,verify} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {extensionRelease} from './extension-release.mjs';

export async function verifyPublicExtension(fetcher,pinned){
  const origin='https://assets.swordlab.dev/orna/extension/';
  const response=await fetcher(origin+'update.json',{redirect:'error',cache:'no-store',signal:AbortSignal.timeout(30000)});
  if(!response.ok) throw Error('Public extension feed unavailable; deploy website assets first');
  const bytes=await response.text();
  if(Buffer.byteLength(bytes)>16384) throw Error('Public feed too large');
  const envelope=JSON.parse(bytes);
  const payload=Buffer.from(envelope.payload,'base64');
  const key=createPublicKey({key:Buffer.concat([Buffer.from('302a300506032b6570032100','hex'),Buffer.from(pinned.trim(),'base64')]),format:'der',type:'spki'});
  if(!verify(null,payload,key,Buffer.from(envelope.signature,'base64'))) throw Error('Public feed signature mismatch');
  const meta=JSON.parse(payload);
  if(meta.kind!=='extension') throw Error('Wrong release kind');
  const release=extensionRelease(meta.version,meta.sha256,meta.size);
  const archive=await fetcher(origin+'releases/'+release.sha256+'/Orna-Extension-'+release.version+'.zip',{method:'HEAD',redirect:'error',signal:AbortSignal.timeout(30000)});
  if(!archive.ok||archive.headers.get('content-type')!=='application/zip'||archive.headers.get('content-length')!==String(release.size)) throw Error('Public extension archive unavailable or wrong size');
  return release;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const pinned=await readFile(new URL('../installer/macos/update-public-key.txt',import.meta.url),'utf8');
  console.log('Verified public extension:',(await verifyPublicExtension(fetch,pinned)).version);
}
