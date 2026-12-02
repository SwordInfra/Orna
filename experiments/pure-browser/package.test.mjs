import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,createHash} from 'node:crypto';
import {assertOwned} from './files.mjs';
import {verifyPackage,validatePath,writeTree} from './package.mjs';
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
const key=publicKey.export({type:'spki',format:'der'}).toString('base64');
function bundle(files,version='0.0.1'){
 const entries=Object.entries(files).map(([path,value])=>{
  const data=Buffer.from(value);
  return {path,size:data.length,sha256:createHash('sha256').update(data).digest('hex'),data:data.toString('base64')};
 });
 const metadata=JSON.stringify({version,files:entries.map(({data,...entry})=>entry)});
 return {metadata,signature:sign(null,Buffer.from(metadata),privateKey).toString('base64'),files:entries.map(({path,data})=>({path,data}))};
}
const files={'manifest.json':JSON.stringify({version:'0.0.1',key:'fixture'}),'src/a.mjs':'export const a=1','vendor/x.bin':Buffer.from([0,255,1]),'installed-version.json':'{"version":"0.0.1"}'};
test('verified bundle preserves nested paths and binary content',async()=>{
 const tree=await verifyPackage(bundle(files),key,{version:'0.0.1',identity:'fixture'});
 assert.deepEqual([...tree.keys()],Object.keys(files));
 assert.deepEqual([...tree.get('vendor/x.bin')],[0,255,1]);
});
test('reject path traversal, aliases, duplicate case, unrelated files and tampering before any writes',async()=>{
 for(const path of ['../outside','src/../a','src//a','src/a\\b','/src/a','src/.hidden','src/CON.txt','src/a.','src/a ','other/foo','src/a:b','src/a\0b'])assert.throws(()=>validatePath(path),undefined,path);
 await assert.rejects(()=>verifyPackage(bundle({...files,'src/A.mjs':'different'}),key,{version:'0.0.1',identity:'fixture'}),/duplicate/i);
 const tampered=bundle(files);tampered.files[1].data=Buffer.from('tampered').toString('base64');
 await assert.rejects(()=>verifyPackage(tampered,key,{version:'0.0.1',identity:'fixture'}),/size|digest/i);
 const bad=bundle(files);bad.metadata=bad.metadata.replace('0.0.1','0.0.2');
 await assert.rejects(()=>verifyPackage(bad,key,{version:'0.0.2',identity:'fixture'}),/signature/i);
 await assert.rejects(()=>verifyPackage(bundle(files),key,{version:'0.0.2',identity:'fixture'}),/version/i);
 await assert.rejects(()=>verifyPackage(bundle(files),key,{version:'0.0.1',identity:'different'}),/identity/i);
});
test('writeTree writes manifest and activation marker last and skips unchanged bytes',async()=>{
 const calls=[];
 const directory={
  async getDirectoryHandle(name,opts){return {async getFileHandle(file){return handle(name+'/'+file)}}},
  async getFileHandle(file){return handle(file)}
 };
 function handle(path){return {async createWritable(){return {async write(bytes){calls.push([path,[...bytes]])},async close(){},async abort(){}}}}}
 const before=new Map([['src/a.mjs',Uint8Array.of(1)]]);
 const next=new Map([['manifest.json',Uint8Array.of(2)],['src/a.mjs',Uint8Array.of(1)],['src/b.mjs',Uint8Array.of(3)],['installed-version.json',Uint8Array.of(4)]]);
 await writeTree(directory,next,{before});
 assert.deepEqual(calls.map(([path])=>path),['src/b.mjs','manifest.json','installed-version.json']);
});

test('reject case-aliased directories and cross-platform file/directory collisions',async()=>{
 for(const extra of [
  {'src/A/one':'a','src/a/two':'b'},
  {'src/a':'a','src/a/child':'b'}
 ])await assert.rejects(()=>verifyPackage(bundle({...files,...extra}),key,{version:'0.0.1',identity:'fixture'}),/duplicate|collision/i);
});
test('incorrect installation directory is rejected without any write',async()=>{
 function fixture(entries){return {async getFileHandle(name){if(!Object.hasOwn(entries,name))throw Error('missing');return {async getFile(){return new Blob([entries[name]])},async createWritable(){assert.fail('must never write')}}}}}
 const wrong=fixture({'installation-token.txt':'other','manifest.json':'{"key":"fixture"}'});
 await assert.rejects(()=>assertOwned(wrong,'mine','fixture'),/Wrong installation directory/);
 await assert.rejects(()=>assertOwned(fixture({}),'mine','fixture'),/Wrong installation directory/);
 await assert.rejects(()=>assertOwned(fixture({'installation-token.txt':'mine','manifest.json':'{"key":"different"}'}),'mine','fixture'),/Wrong extension identity/);
 await assert.doesNotReject(()=>assertOwned(fixture({'installation-token.txt':'mine','manifest.json':'{"key":"fixture"}'}),'mine','fixture'));
});
test('failed payload write cannot publish either activation file',async()=>{
 const writes=[];
 const directory={
  async getDirectoryHandle(name){return {async getFileHandle(file){return handle(name+'/'+file)}}},
  async getFileHandle(file){return handle(file)}
 };
 function handle(path){return {async createWritable(){return {
  async write(){if(path==='src/failure.js')throw Error('Injected write failure');writes.push(path)},
  async close(){},async abort(){}
 }}}}
 const next=new Map([['manifest.json',Uint8Array.of(2)],['src/a.mjs',Uint8Array.of(1)],['src/failure.js',Uint8Array.of(3)],['installed-version.json',Uint8Array.of(4)]]);
 await assert.rejects(()=>writeTree(directory,next,{concurrency:2}),/Injected write failure/);
 assert.deepEqual(writes,['src/a.mjs']);
});
