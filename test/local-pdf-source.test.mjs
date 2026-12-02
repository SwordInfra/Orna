import test from 'node:test';
import assert from 'node:assert/strict';
import {localPdfAccess,readLocalPdf} from '../src/local-pdf-source.mjs';
const safari='Macintosh Version/26.3 Safari/605.1.15';
const url='file:///Users/me/book.pdf';
test('Safari installation declaration permits an attempt, never fabricates permission grant',async()=>{
  const api={runtime:{getManifest:()=>({host_permissions:['file:///*']})},extension:{isAllowedFileSchemeAccess:async()=>false},permissions:{contains:async()=>false}};
  assert.deepEqual(await localPdfAccess(api,safari),{canAttempt:true,granted:false});
  api.permissions.contains=async()=>{throw Error('unsupported')};
  assert.deepEqual(await localPdfAccess(api,safari),{canAttempt:true,granted:false});
  api.runtime.getManifest=()=>({host_permissions:[]});
  assert.equal((await localPdfAccess(api,safari)).canAttempt,false);
  assert.equal((await localPdfAccess(api,'Chrome/158.0')).canAttempt,false);
  api.extension.isAllowedFileSchemeAccess=async()=>true;
  assert.deepEqual(await localPdfAccess(api,'Edg/158.0'),{canAttempt:true,granted:true});
});
test('direct file source uses browser-enforced fetch, no credentials, and safe failure code',async()=>{
  let reads=0;
  const fetcher=async(u,o)=>{reads++;assert.equal(u,url);assert.equal(o.credentials,'omit');assert.equal(o.redirect,'error');assert.equal(o.referrerPolicy,'no-referrer');return new Response('%PDF-1.5');};
  assert.equal(await (await readLocalPdf(url,{headers:{Authorization:'secret'}},{fetcher})).text(),'%PDF-1.5');
  await assert.rejects(readLocalPdf('https://example.test/a.pdf',{}, {fetcher}),{code:'invalid_pdf'});
  assert.equal(reads,1);
  await assert.rejects(readLocalPdf(url,{}, {fetcher:async()=>{throw new TypeError('Load failed');}}),{code:'local_file_read_failed'});
});
