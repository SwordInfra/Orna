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
  assert.ok(has(receiver,target+' opened Orna Reader from R2'));
  assert.ok(has(receiver,target+' published record rename'));
  assert.ok(has(sender,source+' received '+target+' rename'));
  assert.match(a.file?.sha256||'',/^[a-f0-9]{64}$/);
  assert.ok(Number.isSafeInteger(a.file.bytes)&&a.file.bytes>0);
  assert.deepEqual(b.file,a.file,'R2 bytes must match source');
  assert.deepEqual(a.records,b.records,'both devices must agree on restored record identity and metadata');
  assert.equal(a.records.pdf.kind,'pdf');assert.equal(a.records.web.kind,'web');
  assert.equal(a.records.pdf.title,'Orna acceptance renamed PDF');
}

export function verifyLocalPdfStorage(a,b,direction){
  assert.ok(['edge_to_chrome','chrome_to_edge'].includes(direction));
  const [sender,receiver,source,target]=direction==='edge_to_chrome'?[a,b,'Edge','Chrome']:[b,a,'Chrome','Edge'];
  for(const r of [a,b]){
    assert.ok(['local_pdf_storage','cloud_upgrade'].includes(r.scenario));assert.equal(r.scenario,a.scenario);assert.equal(r.direction,direction);
    assert.match(r.file?.sha256||'',/^[a-f0-9]{64}$/);
    assert.ok(Number.isSafeInteger(r.file.bytes)&&r.file.bytes>0);
    assert.equal(r.record?.kind,'pdf');assert.equal(r.record.type,'local');
    assert.match(r.record.url,/^file:\/\//);
    assert.match(r.record.cloudLocalId,/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
    assert.equal(r.record.title,'Orna acceptance renamed local PDF');
    assert.equal(r.first?.page,7);assert.equal(r.reverse?.page,3);
    assert.ok(Number.isSafeInteger(r.first.revision)&&r.first.revision>0);
    assert.ok(Number.isSafeInteger(r.reverse.revision)&&r.reverse.revision>r.first.revision);
    assert.ok(r.first.deviceId&&r.reverse.deviceId);
    assert.notEqual(r.first.deviceId,r.reverse.deviceId);
  }
  const has=(r,name)=>r.cases.some(c=>c.name===name);
  for(const name of [source+' saved local PDF',source+' observed local R2 stored',source+' restored local page 3 in Orna Reader',source+' received '+target+' local rename'])assert.ok(has(sender,name),name);
  for(const name of [target+' local source absent',target+' restored local record without enrollment',target+' opened R2 PDF at page 7 in Orna Reader',target+' published Reader page 3',target+' published local rename'])assert.ok(has(receiver,name),name);
  assert.deepEqual(a.file,b.file,'local PDF R2 bytes must match source');
  assert.deepEqual(a.record,b.record,'shared local record identity and metadata');
  assert.deepEqual(a.first,b.first);assert.deepEqual(a.reverse,b.reverse);
}
