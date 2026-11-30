import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import { verifyPublicExtension } from '../scripts/check-public-extension.mjs';
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const raw=publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('base64');
const hash='a'.repeat(64);
const metadata={kind:'extension',version:'0.0.9',sha256:hash,size:123};
const envelope=meta=>{
  const bytes=Buffer.from(JSON.stringify(meta));
  return JSON.stringify({payload:bytes.toString('base64'),signature:sign(null,bytes,privateKey).toString('base64')});
};
test('native production publishing requires the public signed ZIP and exact immutable size',async()=>{
  const calls=[];
  const fetcher=async (url,opts)=>{
    calls.push([String(url),opts.method??'GET']);
    if(String(url).endsWith('/update.json')) return new Response(envelope(metadata));
    return new Response(null,{headers:{'content-type':'application/zip','content-length':'123'}});
  };
  assert.deepEqual(await verifyPublicExtension(fetcher,raw),metadata);
  assert.deepEqual(calls,[['https://assets.swordlab.dev/orna/extension/update.json','GET'],['https://assets.swordlab.dev/orna/extension/releases/'+hash+'/Orna-Extension-0.0.9.zip','HEAD']]);
  await assert.rejects(verifyPublicExtension(async()=>new Response(null,{status:404}),raw));
  await assert.rejects(verifyPublicExtension(async()=>new Response(envelope({...metadata,kind:'installer'})),raw));
  await assert.rejects(verifyPublicExtension(async url=>String(url).endsWith('/update.json')?new Response(envelope(metadata)):new Response(null,{headers:{'content-length':'124','content-type':'application/zip'}}),raw));
});
