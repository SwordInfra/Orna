import test from 'node:test';
import assert from 'node:assert/strict';
import {fixturePdf} from './native-pdf-fixture.mjs';

test('PDFium page-action fixture adds only fixed local test actions',()=>{
  const normal=fixturePdf().toString();
  const action=fixturePdf('Page action test',{pageOpenAction:true}).toString();
  const positive=fixturePdf('Document action test',{documentOpenAction:true}).toString();
  assert.equal((normal.match(/app\.beep/g)||[]).length,0);
  assert.equal((action.match(/\/AA << \/O << \/S \/JavaScript/g)||[]).length,12);
  assert.equal((action.match(/app\.beep/g)||[]).length,12);
  assert.match(positive,/\/OpenAction << \/S \/JavaScript/);
  assert.equal((positive.match(/app\.beep/g)||[]).length,1);
  for(const pdf of [action,positive]){
    const xref=Number(pdf.match(/startxref\n(\d+)/)[1]);
    assert.equal(pdf.slice(xref,xref+4),'xref');
    const offsets=pdf.slice(xref).split('\n').slice(3,3+27);
    for(const [i,entry] of offsets.entries()){
      assert.ok(pdf.slice(Number(entry.slice(0,10))).startsWith((i+1)+' 0 obj\n'));
    }
    assert.doesNotMatch(pdf,/\/URI|SubmitForm|launchURL/);
  }
});
