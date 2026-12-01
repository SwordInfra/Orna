import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyLibraryStorage} from './library-storage-evidence.mjs';
test('library and R2 evidence rejects source-only reading, mismatched bytes and incomplete reverse sync',()=>{
  const base={scenario:'library_storage',file:{sha256:'a'.repeat(64),bytes:100},records:{pdf:{kind:'pdf',url:'https://example.test/a.pdf',title:'Orna acceptance renamed PDF'},web:{kind:'web',url:'https://example.test/b',title:'Web'}}};
  const a={...base,cases:['Edge saved PDF and web records','Edge observed R2 stored','Edge received Chrome rename'].map(name=>({name}))};
  const b={...base,cases:['Chrome restored records without enrollment','Chrome opened native reader from R2','Chrome published record rename'].map(name=>({name}))};
  verifyLibraryStorage(a,b);
  assert.throws(()=>verifyLibraryStorage(a,{...b,file:{...b.file,bytes:99}}),/R2 bytes/);
  assert.throws(()=>verifyLibraryStorage(a,{...b,cases:b.cases.filter(c=>!c.name.includes('native reader'))}));
  assert.throws(()=>verifyLibraryStorage({...a,cases:a.cases.slice(0,2)},b));
  assert.throws(()=>verifyLibraryStorage(a,{...b,records:{...b.records,pdf:{...b.records.pdf,title:'wrong'}}}));
});

test('reverse direction requires Chrome upload and actual Edge cloud read',()=>{
  const base={scenario:'library_storage',direction:'chrome_to_edge',file:{sha256:'a'.repeat(64),bytes:100},records:{pdf:{kind:'pdf',url:'https://example.test/a.pdf',title:'Orna acceptance renamed PDF'},web:{kind:'web',url:'https://example.test/b',title:'Web'}}};
  const b={...base,cases:['Chrome saved PDF and web records','Chrome observed R2 stored','Chrome received Edge rename'].map(name=>({name}))};
  const a={...base,cases:['Edge restored records without enrollment','Edge opened native reader from R2','Edge published record rename'].map(name=>({name}))};
  verifyLibraryStorage(a,b,'chrome_to_edge');
  assert.throws(()=>verifyLibraryStorage(a,{...b,cases:b.cases.slice(1)},'chrome_to_edge'));
});
