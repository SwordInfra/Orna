import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';

test('independent runner verifier accepts shared default hostname but rejects a shared boot',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'orna-host-proof-'));
  try{
    const common={mode:'smoke',result:'passed',run:'1',attempt:'1',version:'0.0.7',host:'a'.repeat(64),cases:[{name:'native online PDF capture'}]};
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
