import assert from 'node:assert/strict';
export function verifyLibraryStorage(a,b){
  assert.equal(a.scenario,'library_storage');assert.equal(b.scenario,a.scenario);
  const has=(r,name)=>r.cases.some(c=>c.name===name);
  assert.ok(has(a,'Edge saved PDF and web records'));
  assert.ok(has(a,'Edge observed R2 stored'));
  assert.ok(has(b,'Chrome restored records without enrollment'));
  assert.ok(has(b,'Chrome opened native reader from R2'));
  assert.ok(has(b,'Chrome published record rename'));
  assert.ok(has(a,'Edge received Chrome rename'));
  assert.match(a.file?.sha256||'',/^[a-f0-9]{64}$/);
  assert.ok(Number.isSafeInteger(a.file.bytes)&&a.file.bytes>0);
  assert.deepEqual(b.file,a.file,'R2 bytes must match source');
  assert.deepEqual(a.records,b.records,'both devices must agree on restored record identity and metadata');
  assert.equal(a.records.pdf.kind,'pdf');assert.equal(a.records.web.kind,'web');
  assert.equal(a.records.pdf.title,'Orna acceptance renamed PDF');
}
