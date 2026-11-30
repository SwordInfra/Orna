import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,verify,createHash} from 'node:crypto';
import {signedUpdate} from '../scripts/sign-update.mjs';

test('signed update manifest binds exact version, hash and size; rejects wrong signing key',()=>{
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const pem=privateKey.export({format:'pem',type:'pkcs8'});
  const raw=publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('base64');
  const hash=createHash('sha256').update('DMG').digest('hex');
  const envelope=signedUpdate('0.0.4',hash,3,pem,raw);
  const bytes=Buffer.from(envelope.payload,'base64');
  assert.deepEqual(JSON.parse(bytes),{kind:'installer',version:'0.0.4',sha256:hash,size:3});
  assert.ok(verify(null,bytes,publicKey,Buffer.from(envelope.signature,'base64')));
  assert.equal(verify(null,Buffer.from('tampered'),publicKey,Buffer.from(envelope.signature,'base64')),false);
  assert.throws(()=>signedUpdate('0.0.4',hash,3,pem,Buffer.alloc(32).toString('base64')));
  for(const args of [['../x',hash,3],['0.0.4','x',3],['0.0.4',hash,0]])assert.throws(()=>signedUpdate(...args,pem,raw));
});
