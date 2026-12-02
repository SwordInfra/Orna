import {createPrivateKey,createPublicKey,sign,createHash} from 'node:crypto';
import {readFile,writeFile,stat} from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {resolve,basename} from 'node:path';
export function signedUpdate(version,sha256,size,pem,pinned){
  if(!/^\d+(?:\.\d+){2}$/.test(version)||!/^([a-f0-9]{64})$/.test(sha256)||!Number.isSafeInteger(size)||size<=0||size>536870912)throw Error('Invalid update metadata');
  const key=createPrivateKey(pem);
  if(key.asymmetricKeyType!=='ed25519'||createPublicKey(key).export({format:'der',type:'spki'}).subarray(-32).toString('base64')!==pinned.trim())throw Error('Update signing key does not match pinned public key');
  const payload=Buffer.from(JSON.stringify({kind:"installer",version,sha256,size}));
  return {payload:payload.toString('base64'),signature:sign(null,payload,key).toString('base64')};
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [file,out]=process.argv.slice(2), version=/^Orna-Installer-macOS-(\d+\.\d+\.\d+)\.dmg$/.exec(basename(file||''))?.[1];
  if(!version||!out||!process.env.ORNA_UPDATE_SIGNING_KEY)throw Error('Missing update signing inputs');
  const hash=createHash('sha256');for await(const chunk of createReadStream(file))hash.update(chunk);
  const pinned=await readFile(new URL('../installer/macos/update-public-key.txt',import.meta.url),'utf8');
  await writeFile(out,JSON.stringify(signedUpdate(version,hash.digest('hex'),(await stat(file)).size,process.env.ORNA_UPDATE_SIGNING_KEY,pinned)));
}
