import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readUninstalledState,uninstalledStateConfirmed,extensionListStatus} from './uninstalled-state.mjs';

const id='c'.repeat(32);
test('uninstall distinguishes a leftover preference record from actual installed metadata',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'orna-uninstall-test-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const profile=join(dir,'Default');
 await mkdir(profile);
 const prefs=async(name,entry)=>writeFile(join(profile,name),JSON.stringify({extensions:{settings:entry===undefined?{}:{[id]:entry}}}));
 await prefs('Preferences');
 await prefs('Secure Preferences',{});
 let state=await readUninstalledState(dir,id);
 assert.deepEqual(state.directories,[]);
 assert.deepEqual(state.preferences['Secure Preferences'],{present:true,keys:[],installationKeys:[]});
 assert.equal(uninstalledStateConfirmed(state),true);
 // Chromium may retain unrelated bookkeeping after explicit removal.
 await prefs('Secure Preferences',{external_uninstall:true,ack_external:true});
 state=await readUninstalledState(dir,id);
 assert.equal(uninstalledStateConfirmed(state),true);
 for(const entry of [{manifest:{version:'1.0.78'}},{path:'1.0.78_0'},{state:0},{disable_reasons:[1]},{delayed_install_info:{}},{location:1}]){
  await prefs('Secure Preferences',entry);
  assert.equal(uninstalledStateConfirmed(await readUninstalledState(dir,id)),false);
 }
 await prefs('Secure Preferences',{});
 await mkdir(join(profile,'Extensions',id,'1.0.78_0'),{recursive:true});
 assert.equal(uninstalledStateConfirmed(await readUninstalledState(dir,id)),false);
 await rm(join(profile,'Extensions'),{recursive:true,force:true});
 await writeFile(join(profile,'Secure Preferences'),'{broken');
 await assert.rejects(readUninstalledState(dir,id),/JSON|Unexpected/);
 await rm(join(profile,'Secure Preferences'));
 await assert.rejects(readUninstalledState(dir,id),/ENOENT/);
 await assert.rejects(readUninstalledState(dir,'../other'),/identity/);
 assert.equal(uninstalledStateConfirmed({directories:[],preferences:{}}),false);
});
test('extension list must be hydrated and exact same test title must be absent after restart',()=>{
 const list='- heading "Extensions" [level=1]\n- text: Installed extensions\n- text: Google Docs Offline\n- text: Explore new extensions';
 assert.deepEqual(extensionListStatus(list,'OrnaCI-E'),{ready:true,present:false});
 assert.deepEqual(extensionListStatus(list+'\n- text: OrnaCI-E','OrnaCI-E'),{ready:true,present:true});
 assert.deepEqual(extensionListStatus('- heading "Extensions" [level=1]','OrnaCI-E'),{ready:false,present:false});
});

test('post-consent observer uses a fresh hydrated page on every probe and rejects a retained card',async()=>{
 const {observeFreshExtensionList}=await import('./uninstalled-state.mjs');
 const list='- heading "Extensions" [level=1]\n- banner: Installed extensions\n- text: Explore new extensions';
 const samples=[list+'\n- text: OrnaCI-E',list,'- heading "Extensions" [level=1]'];
 const opened=[],closed=[],observed=[];
 const fixture={
  open:async()=>{const p={i:opened.length};opened.push(p);return p;},
  read:async p=>samples[p.i],
  close:async p=>closed.push(p),
  record:async (aria,status)=>observed.push(status),
  title:'OrnaCI-E'
 };
 assert.equal(await observeFreshExtensionList(fixture),true);
 assert.equal(await observeFreshExtensionList(fixture),false);
 await assert.rejects(()=>observeFreshExtensionList(fixture),/not hydrated/);
 assert.deepEqual(opened,closed);
 assert.deepEqual(observed,[{ready:true,present:true},{ready:true,present:false},{ready:false,present:false}]);
});
