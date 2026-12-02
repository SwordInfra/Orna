import test from 'node:test';
import assert from 'node:assert/strict';
import {releaseMetadata,updateXML,parseUpdateXML,publishCRX,PROFILE_NAMES,CRX_BASE} from '../scripts/crx-release.mjs';
const id='a'.repeat(32),hash='b'.repeat(64),version='0.0.57';
const meta=()=>releaseMetadata({id,sha256:hash,version,size:1024});
test('strict update XML binds one stable identity and immutable package URL',()=>{
 const value=meta(),xml=updateXML(value);
 assert.deepEqual(parseUpdateXML(xml,id),{id,version,sha256:hash,key:value.key,url:CRX_BASE+'releases/'+hash+'/Orna-'+version+'.crx'});
 for(const invalid of [xml.replace(id,'c'.repeat(32)),xml.replace('assets.swordlab.dev','evil.example'),xml.replace(version,'../x'),xml.replace('</gupdate>','<app/></gupdate>'),'<!DOCTYPE x>'+xml])
  assert.throws(()=>parseUpdateXML(invalid,id));
 for(const args of [{id:'bad'},{sha256:'bad'},{version:'../x'},{size:0}])assert.throws(()=>releaseMetadata({...value,...args}));
});
test('publish verifies artifacts on public origin before pointer, rejects rollback and same-version identity changes',async()=>{
 const trace=[];
 const fixture={release:meta(),archive:'package',profiles:{edge:'edge-profile',chrome:'chrome-profile'},feed:'feed',current:async()=>null,
  put:async x=>trace.push('put:'+x.key),verifyPublic:async x=>trace.push('verify:'+x.key)};
 assert.equal(await publishCRX(fixture),'publish');
 const archive=meta().key;
 assert.deepEqual(trace,['put:'+archive,'verify:'+archive,...PROFILE_NAMES.flatMap(p=>['put:'+p.key,'verify:'+p.key]),'put:orna/crx/update.xml','verify:orna/crx/update.xml']);
 trace.length=0;
 assert.equal(await publishCRX({...fixture,current:async()=>({version,id,sha256:hash})}),'skip');
 assert.deepEqual(trace,[]);
 await assert.rejects(publishCRX({...fixture,current:async()=>({version:'0.0.58',id,sha256:hash})}),/downgrade/);
 await assert.rejects(publishCRX({...fixture,current:async()=>({version,id,sha256:'c'.repeat(64)})}),/immutable/);
 await assert.rejects(publishCRX({...fixture,current:async()=>({version:'0.0.56',id:'c'.repeat(32),sha256:hash})}),/identity/);
 trace.length=0;
 await assert.rejects(publishCRX({...fixture,verifyPublic:async()=>{throw Error('unreachable')}}),/unreachable/);
 assert.deepEqual(trace,['put:'+archive]);
});
test('pointer change during staging stops publication',async()=>{
 let checks=0;
 const writes=[];
 await assert.rejects(publishCRX({release:meta(),archive:'package',profiles:{edge:'a',chrome:'b'},feed:'feed',
 current:async()=>++checks===1?null:{version:'0.0.58',id,sha256:hash},put:async x=>writes.push(x.key),verifyPublic:async()=>{}}),/changed/);
 assert.ok(!writes.includes('orna/crx/update.xml'));
});
