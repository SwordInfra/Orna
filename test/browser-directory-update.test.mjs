import test from 'node:test';
import assert from 'node:assert/strict';
import {validateInstallRecord, INSTALL_RECORD, updateDirectory, authorizeDirectory} from '../src/browser-directory-update.mjs';
const enc=new TextEncoder(), data=value=>enc.encode(typeof value==='string'?value:JSON.stringify(value));
const manifest={manifest_version:3,key:'test',version:'0.0.56'};
const old=new Map([['manifest.json',data(manifest)],['installed-version.json',data({version:manifest.version})],['src/a.js',data('old')],['src/obsolete.js',data('remove')]]);
const next=new Map([['manifest.json',data({...manifest,version:'0.0.57'})],['installed-version.json',data({version:'0.0.57'})],['src/a.js',data('new')],['src/add.js',data('added')]]);
const release=v=>({kind:'extension',version:v,sha256:'a'.repeat(64),size:123});
const record={schema:1,token:'00000000-0000-4000-8000-000000000000',release:release('0.0.56')};
function fixture({token=record.token,fail}={}){
 const files=new Map([...old,[INSTALL_RECORD,data({...record,token})]]), writes=[];
 const dir=(prefix='')=>({
  name:'Orna',
  async *entries(){const names=new Map();for(const key of files.keys()){
   if(!key.startsWith(prefix))continue;const [name,...rest]=key.slice(prefix.length).split('/');
   names.set(name,rest.length?{kind:'directory',...dir(prefix+name+'/')}:{kind:'file'});
  }yield* names;},
  async getDirectoryHandle(name){return dir(prefix+name+'/')},
  async getFileHandle(name,{create=false}={}){const path=prefix+name;if(!files.has(path)&&!create)throw new DOMException('missing','NotFoundError');return {
   async getFile(){return new Blob([files.get(path)])},
   async createWritable(){return {async write(bytes){if(fail?.(path))throw Error('write failed');this.bytes=bytes},async close(){files.set(path,this.bytes);writes.push(path)},async abort(){}}}
  }},
  async removeEntry(name){files.delete(prefix+name);writes.push('remove:'+prefix+name)}
 });
 return {files,writes,root:dir()};
}
const target=release('0.0.57');
test('bind only the original installation identity; retain the token and commit version last',async()=>{
 const f=fixture();await updateDirectory(f.root,{record,oldTree:old,newTree:next,target});
 assert.equal(new TextDecoder().decode(f.files.get('src/a.js')),'new');
 assert.equal(f.files.has('src/obsolete.js'),false);
 assert.deepEqual(JSON.parse(new TextDecoder().decode(f.files.get(INSTALL_RECORD))),{...record,release:target});
 assert.equal(f.writes.at(-1),INSTALL_RECORD);
 assert.deepEqual(f.writes.slice(-3),['manifest.json','installed-version.json',INSTALL_RECORD]);
 const wrong=fixture({token:'10000000-0000-4000-8000-000000000000'});
 await assert.rejects(()=>updateDirectory(wrong.root,{record,oldTree:old,newTree:next,target}),/installation/i);
 assert.equal(wrong.writes.length,0);
});
test('modified or unexpected files refuse an update before any writes',async()=>{
 for(const change of [f=>f.files.set('src/a.js',data('edited')),f=>f.files.set('personal.txt',data('keep')),f=>f.files.set('src/add.js',data('keep'))]){
  const f=fixture();change(f);await assert.rejects(()=>updateDirectory(f.root,{record,oldTree:old,newTree:next,target}));assert.deepEqual(f.writes,[]);
 }
});
test('failed file replacement rolls back changes and does not publish a new version',async()=>{
 let failed=false;
 const f=fixture({fail:path=>{if(path==='src/add.js'&&!failed){failed=true;return true}}});
 await assert.rejects(()=>updateDirectory(f.root,{record,oldTree:old,newTree:next,target}),/write failed/);
 assert.deepEqual(f.files,new Map([...old,[INSTALL_RECORD,data(record)]]));
});
test('stored handles are reused and only request permission when necessary',async()=>{
 let picked=0,prompts=0;
 const handle={queryPermission:async()=> 'prompt',requestPermission:async()=>{prompts++;return 'granted'}};
 const picker=async()=>{picked++;return handle};
 assert.equal(await authorizeDirectory({handle,picker}),handle);assert.equal(prompts,1);assert.equal(picked,0);
 handle.queryPermission=async()=> 'granted';assert.equal(await authorizeDirectory({handle,picker}),handle);assert.equal(prompts,1);
 assert.equal(await authorizeDirectory({picker}),handle);assert.equal(picked,1);
 handle.queryPermission=async()=> 'denied';handle.requestPermission=async()=> 'denied';
 await assert.rejects(()=>authorizeDirectory({handle,picker}),/permission/i);
});
test('validate browser installation record, reject malformed or unsupported release metadata',()=>{
 assert.deepEqual(validateInstallRecord(record),record);
 for(const value of [null,{}, {...record,token:'wrong'}, {...record,release:{...record.release,sha256:'bad'}}])assert.equal(validateInstallRecord(value),null);
});
