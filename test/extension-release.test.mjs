import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { extensionRelease, signedExtensionUpdate, publishedExtensionVersion, publishExtension } from '../scripts/extension-release.mjs';

const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const pem=privateKey.export({format:'pem',type:'pkcs8'});
const pinned=publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('base64');
const hash='a'.repeat(64);
const meta=extensionRelease('0.0.9',hash,123);
test('extension metadata binds kind, version, hash, size and immutable artifact path',()=>{
  assert.deepEqual(meta,{kind:'extension',version:'0.0.9',sha256:hash,size:123});
  const envelope=signedExtensionUpdate(meta,pem,pinned);
  const payload=Buffer.from(envelope.payload,'base64');
  assert.deepEqual(JSON.parse(payload),meta);
  assert.ok(verify(null,payload,publicKey,Buffer.from(envelope.signature,'base64')));
  assert.equal(verify(null,Buffer.from(payload.toString().replace('extension','installer')),publicKey,Buffer.from(envelope.signature,'base64')),false);
  assert.throws(()=>signedExtensionUpdate(meta,pem,'bad-key'));
  assert.throws(()=>signedExtensionUpdate({...meta,kind:'installer'},pem,pinned));
  for(const args of [['../bad',hash,1],['0.0.99999',hash,1],['0.0.9','bad',1],['0.0.9',hash,0],['0.0.9',hash,536870913]]) assert.throws(()=>extensionRelease(...args));
});
test('version preflight uses the extension feed pointer, not the legacy DMG',()=>{
  const obj={key:'orna/extension/update.json',size:240,http_metadata:{contentDisposition:'attachment; filename=Orna-Extension-0.0.9.json'}};
  assert.equal(publishedExtensionVersion({success:true,result:[obj]}),'0.0.9');
  assert.equal(publishedExtensionVersion({success:true,result:[{...obj,key:'orna/macos/latest.dmg'}]}),null);
  assert.throws(()=>publishedExtensionVersion({success:true,result:[{...obj,size:0}]}));
  assert.throws(()=>publishedExtensionVersion({success:false}));
  assert.throws(()=>publishedExtensionVersion({success:true,result:[{...obj,http_metadata:{contentDisposition:'wrong'}}]}));
});
test('publication writes immutable archive before a single signed pointer; skip and downgrade are fail-closed',async()=>{
  const putCalls=[];
  const put=async (object)=>putCalls.push(object);
  const inputs={release:meta,archive:'/tmp/example.zip',feed:'/tmp/update.json',put};
  assert.equal(await publishExtension({...inputs,current:'0.0.8'}),'publish');
  assert.deepEqual(putCalls.map(x=>x.key),[`orna/extension/releases/${hash}/Orna-Extension-0.0.9.zip`,'orna/extension/update.json']);
  assert.match(putCalls[0].cacheControl,/immutable/);
  assert.equal(putCalls[1].cacheControl,'no-store');
  assert.equal(putCalls[1].contentDisposition,'attachment; filename=Orna-Extension-0.0.9.json');
  putCalls.length=0;
  assert.equal(await publishExtension({...inputs,current:'0.0.9'}),'skip');
  assert.equal(putCalls.length,0);
  await assert.rejects(publishExtension({...inputs,current:'0.0.10'}),/downgrade/);
  await assert.rejects(publishExtension({...inputs,current:null,put:async x=>{putCalls.push(x);throw Error('upload failed')}}),/upload failed/);
  assert.equal(putCalls.length,1);
});
test('Linux ZIP builder preserves root-relative payload, is deterministic, rejects symlinks and unsafe names',async()=>{
  const root=await mkdtemp(join(tmpdir(),'orna-zip-'));
  try{
    const payload=join(root,'payload'); await mkdir(payload);
    await writeFile(join(payload,'manifest.json'),JSON.stringify({version:'0.0.9',key:(await readFile('installer/macos/extension-public-key.txt','utf8')).trim()}));
    await mkdir(join(payload,'src')); await writeFile(join(payload,'src','test.js'),'test');
    const run=out=>execFileSync('python3',['scripts/build-extension-zip.py',payload,out],{stdio:'pipe'});
    const first=join(root,'first.zip'),second=join(root,'second.zip');
    run(first);run(second);
    assert.deepEqual(await readFile(first),await readFile(second));
    const listing=execFileSync('python3',['-c','import sys,zipfile; print("\\n".join(zipfile.ZipFile(sys.argv[1]).namelist()))',first],{encoding:'utf8'});
    assert.equal(listing,'manifest.json\nsrc/test.js\n');
    await writeFile(join(payload,'manifest.json'),JSON.stringify({version:'0.0.9',key:'incorrect'}));
    assert.throws(()=>run(join(root,'wrong-key.zip')));
    await writeFile(join(payload,'manifest.json'),JSON.stringify({version:'0.0.9',key:(await readFile('installer/macos/extension-public-key.txt','utf8')).trim()}));
    await symlink('/etc/passwd',join(payload,'leak'));
    assert.throws(()=>run(join(root,'unsafe.zip')));
    await rm(join(payload,'leak'));
    await writeFile(join(payload,'bad\\name'),'bad');
    assert.throws(()=>run(join(root,'unsafe-name.zip')));
  }finally{await rm(root,{recursive:true,force:true})}
});
