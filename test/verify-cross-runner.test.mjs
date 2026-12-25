import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';

test('independent runner verifier accepts shared default hostname but rejects a shared boot',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'orna-host-proof-'));
  try{
    const common={mode:'smoke',result:'passed',run:'1',attempt:'1',version:'0.0.7',host:'a'.repeat(64),cases:[{name:'Orna Reader saved online PDF progress'}]};
    const a={...common,role:'A',boot:'b'.repeat(64)};
    const b={...common,role:'B',boot:'c'.repeat(64)};
    await writeFile(join(dir,'cross-runner-A.json'),JSON.stringify(a));
    const run=async proof=>{
      await writeFile(join(dir,'cross-runner-B.json'),JSON.stringify(proof));
      return spawnSync(process.execPath,['test/verify-cross-runner.mjs',dir,'smoke'],{encoding:'utf8'});
    };
    assert.equal((await run(b)).status,0);
    const sameBoot=await run({...b,boot:a.boot});
    assert.notEqual(sameBoot.status,0);
    assert.match(sameBoot.stderr,/different Linux boot identities required/);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('mixed-browser proof requires actual branded browsers, separate boots and matching commit',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'orna-mixed-proof-'));
  try{
    const common={mode:'smoke',result:'passed',run:'1',attempt:'1',version:'0.0.28',host:'a'.repeat(64),commit:'f'.repeat(40),cases:[{name:'Orna Reader saved online PDF progress'}]};
    const a={...common,role:'A',boot:'b'.repeat(64),edge:'Microsoft Edge 158.0.4370.33'};
    const b={...common,role:'B',boot:'c'.repeat(64),browser:'Google Chrome 158.0.8127.36'};
    await writeFile(join(dir,'cross-runner-A.json'),JSON.stringify(a));
    const run=async proof=>{
      await writeFile(join(dir,'cross-runner-B.json'),JSON.stringify(proof));
      return spawnSync(process.execPath,['test/verify-cross-runner.mjs',dir,'smoke','mixed'],{encoding:'utf8'});
    };
    assert.equal((await run(b)).status,0);
    assert.notEqual((await run({...b,browser:'Chromium 158'})).status,0);
    assert.notEqual((await run({...b,commit:'0'.repeat(40)})).status,0);
    assert.notEqual((await run({...b,boot:a.boot})).status,0);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('mixed production evidence requires Chrome Reader progress and restart',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'orna-production-proof-'));
  try{
    const common={mode:'production',result:'passed',run:'1',attempt:'1',version:'0.0.31',host:'a'.repeat(64),commit:'f'.repeat(40),account:'d'.repeat(64),settings:{sync_mode:'orna_cloud',sync_local_pdfs:false,store_online_pdfs:false,online_pdf_preference:'source',updated_at:10},first:{page:7,revision:1,deviceId:'A'},reverse:{page:3,revision:2,deviceId:'B'}};
    const a={...common,role:'A',boot:'b'.repeat(64),edge:'Microsoft Edge 158',cases:[{name:'A restores B page 3 from production'}]};
    const cases=[{name:'B restores A page 7 from production'},{name:'Chrome actual scroll updates shared Orna record without another gesture',initial:7,page:3},{name:'Chrome restart preserves login and restores page 3'}];
    const b={...common,role:'B',boot:'c'.repeat(64),browser:'Google Chrome 158',cases};
    await writeFile(join(dir,'cross-runner-A.json'),JSON.stringify(a));
    const run=async proof=>{
      await writeFile(join(dir,'cross-runner-B.json'),JSON.stringify(proof));
      return spawnSync(process.execPath,['test/verify-cross-runner.mjs',dir,'production','mixed'],{encoding:'utf8'});
    };
    assert.equal((await run(b)).status,0);
    assert.notEqual((await run({...b,cases:cases.filter((_,i)=>i!==1)})).status,0);
    assert.notEqual((await run({...b,cases:cases.slice(0,2)})).status,0);
    assert.notEqual((await run({...b,settings:{...b.settings,updated_at:11}})).status,0);
    assert.notEqual((await run({...b,settings:{...b.settings,sync_local_pdfs:true}})).status,0);
    assert.notEqual((await run({...b,reverse:{...b.reverse,deviceId:'A'}})).status,0);
  }finally{await rm(dir,{recursive:true,force:true});}
});
