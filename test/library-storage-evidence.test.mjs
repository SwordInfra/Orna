import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyLibraryStorage,verifyLocalPdfStorage} from './library-storage-evidence.mjs';
test('library and R2 evidence rejects source-only reading, mismatched bytes and incomplete reverse sync',()=>{
  const base={scenario:'library_storage',file:{sha256:'a'.repeat(64),bytes:100},records:{pdf:{kind:'pdf',url:'https://example.test/a.pdf',title:'Orna acceptance renamed PDF'},web:{kind:'web',url:'https://example.test/b',title:'Web'}}};
  const a={...base,cases:['Edge saved PDF and web records','Edge observed R2 stored','Edge received Chrome rename'].map(name=>({name}))};
  const b={...base,cases:['Chrome restored records without enrollment','Chrome opened Orna Reader from R2','Chrome published record rename'].map(name=>({name}))};
  verifyLibraryStorage(a,b);
  assert.throws(()=>verifyLibraryStorage(a,{...b,file:{...b.file,bytes:99}}),/R2 bytes/);
  assert.throws(()=>verifyLibraryStorage(a,{...b,cases:b.cases.filter(c=>!c.name.includes('Orna Reader'))}));
  assert.throws(()=>verifyLibraryStorage({...a,cases:a.cases.slice(0,2)},b));
  assert.throws(()=>verifyLibraryStorage(a,{...b,records:{...b.records,pdf:{...b.records.pdf,title:'wrong'}}}));
});

test('reverse direction requires Chrome upload and actual Edge cloud read',()=>{
  const base={scenario:'library_storage',direction:'chrome_to_edge',file:{sha256:'a'.repeat(64),bytes:100},records:{pdf:{kind:'pdf',url:'https://example.test/a.pdf',title:'Orna acceptance renamed PDF'},web:{kind:'web',url:'https://example.test/b',title:'Web'}}};
  const b={...base,cases:['Chrome saved PDF and web records','Chrome observed R2 stored','Chrome received Edge rename'].map(name=>({name}))};
  const a={...base,cases:['Edge restored records without enrollment','Edge opened Orna Reader from R2','Edge published record rename'].map(name=>({name}))};
  verifyLibraryStorage(a,b,'chrome_to_edge');
  assert.throws(()=>verifyLibraryStorage(a,{...b,cases:b.cases.slice(1)},'chrome_to_edge'));
});

test('local PDF evidence requires absent source, shared ID, integrity and Reader page round trip in either direction',()=>{
  for(const direction of ['edge_to_chrome','chrome_to_edge']){
    const [source,target]=direction==='edge_to_chrome'?['Edge','Chrome']:['Chrome','Edge'];
    const common={scenario:'local_pdf_storage',direction,file:{sha256:'a'.repeat(64),bytes:123},record:{kind:'pdf',type:'local',url:'file:///tmp/orna-fixture.pdf',cloudLocalId:'12345678-1234-4234-8234-123456789012',title:'Orna acceptance renamed local PDF'},first:{page:7,revision:1,deviceId:'sender'},reverse:{page:3,revision:2,deviceId:'receiver'}};
    const sender={...common,cases:[source+' saved local PDF',source+' observed local R2 stored',source+' restored local page 3 in Orna Reader',source+' received '+target+' local rename'].map(name=>({name}))};
    const receiver={...common,cases:[target+' local source absent',target+' restored local record without enrollment',target+' opened R2 PDF at page 7 in Orna Reader',target+' published Reader page 3',target+' published local rename'].map(name=>({name}))};
    const check=(s,r)=>direction==='edge_to_chrome'?verifyLocalPdfStorage(s,r,direction):verifyLocalPdfStorage(r,s,direction);
    check(sender,receiver);
    assert.throws(()=>check(sender,{...receiver,cases:receiver.cases.slice(1)}));
    assert.throws(()=>check(sender,{...receiver,file:{...receiver.file,bytes:124}}));
    assert.throws(()=>check(sender,{...receiver,reverse:{...receiver.reverse,deviceId:'sender'}}));
    assert.throws(()=>check(sender,{...receiver,record:{...receiver.record,cloudLocalId:crypto.randomUUID()}}));
  }
});
