import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,verify} from 'node:crypto';
import {windowsVersion,signedWindows} from '../scripts/windows-release.mjs';
test('Windows release uses only the Windows pointer, fails closed on bad metadata',()=>{
  assert.equal(windowsVersion({success:true,result:[{key:'orna/macos/latest.dmg'}]}),null);
  assert.equal(windowsVersion({success:true,result:[{key:'orna/windows/latest.exe',size:42,http_metadata:{contentDisposition:'attachment; filename=Orna-Installer-1.0.0.exe'}}]}),'1.0.0');
  assert.equal(windowsVersion({success:true,result:[{key:'orna/windows/latest.exe',size:42,http_metadata:{contentDisposition:'attachment; filename=Orna-Installer-Windows-1.0.0.exe'}}]}),'1.0.0');
  assert.throws(()=>windowsVersion({success:true,result:[{key:'orna/windows/latest.exe',size:42,http_metadata:{contentDisposition:'attachment; filename=Orna-Installer-macOS-1.0.0.exe'}}]}));
  assert.throws(()=>windowsVersion({success:true,result:[{key:'orna/windows/latest.exe',size:42,http_metadata:{contentDisposition:'attachment; filename=bad.exe'}}]}));
});
test('Windows feed has a platform-specific signed kind',()=>{
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const pem=privateKey.export({format:'pem',type:'pkcs8'});
  const pin=publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('base64');
  const result=signedWindows('1.0.0','a'.repeat(64),42,pem,pin);
  const payload=Buffer.from(result.payload,'base64');
  assert.equal(JSON.parse(payload).kind,'windows-installer');
  assert.equal(verify(null,payload,publicKey,Buffer.from(result.signature,'base64')),true);
  assert.throws(()=>signedWindows('1.0.0','a'.repeat(64),42,pem,'bad'));
  assert.throws(()=>signedWindows('1.0.0','a'.repeat(64),0,pem,pin));
});
