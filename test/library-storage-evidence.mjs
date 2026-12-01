import assert from 'node:assert/strict';
export function verifyLibraryStorage(a,b,direction='edge_to_chrome'){
  assert.equal(a.scenario,'library_storage');assert.equal(b.scenario,a.scenario);
  assert.ok(['edge_to_chrome','chrome_to_edge'].includes(direction));
  assert.equal(a.direction||'edge_to_chrome',direction);
  assert.equal(b.direction||'edge_to_chrome',direction);
  const [sender,receiver,source,target]=direction==='edge_to_chrome'?[a,b,'Edge','Chrome']:[b,a,'Chrome','Edge'];
  const has=(r,name)=>r.cases.some(c=>c.name===name);
  assert.ok(has(sender,source+' saved PDF and web records'));
  assert.ok(has(sender,source+' observed R2 stored'));
  assert.ok(has(receiver,target+' restored records without enrollment'));
  assert.ok(has(receiver,target+' opened native reader from R2'));
  assert.ok(has(receiver,target+' published record rename'));
  assert.ok(has(sender,source+' received '+target+' rename'));
  assert.match(a.file?.sha256||'',/^[a-f0-9]{64}$/);
  assert.ok(Number.isSafeInteger(a.file.bytes)&&a.file.bytes>0);
  assert.deepEqual(b.file,a.file,'R2 bytes must match source');
  assert.deepEqual(a.records,b.records,'both devices must agree on restored record identity and metadata');
  assert.equal(a.records.pdf.kind,'pdf');assert.equal(a.records.web.kind,'web');
  assert.equal(a.records.pdf.title,'Orna acceptance renamed PDF');
}
