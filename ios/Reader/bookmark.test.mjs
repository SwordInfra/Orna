import test from 'node:test';
import assert from 'node:assert/strict';
import {drawBookmark} from './bookmark-art.mjs';

// A fixed-width surface makes wrapping independent of installed fonts.
function paper(t){
  const lines=[],other=[];
  const context={
    measureText:value=>({width:[...value].length*52}),
    fillText(value,x){(x===78?lines:other).push(value);},
    fillRect(){},save(){},restore(){},drawImage(){},translate(){},scale(){},fill(){},stroke(){},
    createPattern(){},createImageData:()=>({data:[]}),putImageData(){},
    createLinearGradient:()=>({addColorStop(){}}),
  };
  const canvas={getContext:()=>context};
  globalThis.Path2D=class {};
  globalThis.document={createElement:()=>({...canvas})};
  t.after(()=>{delete globalThis.Path2D;delete globalThis.document;});
  return {canvas,lines,other};
}
const hero={naturalWidth:1296,naturalHeight:1215};
test('long bookmark keeps graphemes, empty lines and punctuation without a source URL',t=>{
  const {canvas,lines,other}=paper(t);
  const text='山'.repeat(15)+'👩‍💻e\u0301'+'。'.repeat(40)+'\n\n'+'小舟'.repeat(310);
  const options={text,theme:1,size:1,type:0,title:'https://example.invalid/private.pdf',hero,date:'2027.01.01'};
  assert.ok(drawBookmark(canvas,options));
  assert.equal(canvas.width,1080);
  assert.ok(canvas.height>2100&&canvas.height<=8192);
  assert.equal(lines.join(''),text.replaceAll('\n',''));
  assert.ok(lines.includes('')&&lines.some(line=>line.includes('👩‍💻e\u0301')));
  assert.ok(lines.every(line=>[...line].length<=17));
  assert.deepEqual(other,['Orna Reader','2027.01.01']);
});
test('very long words wrap and disabling metadata leaves only the brand and excerpt',t=>{
  const {canvas,lines,other}=paper(t);
  const text='w'.repeat(100)+' end';
  assert.ok(drawBookmark(canvas,{text,hero,title:'私密书名',credit:false,dated:false,qr:false,theme:1}));
  assert.equal(lines.join(''),text);
  assert.ok(lines.every(line=>line.length<=17));
  assert.deepEqual(other,['Orna']);
});
test('a bookmark outside the export budget offers reselection instead of clipping',t=>{
  const {canvas,lines}=paper(t);
  for(const text of ['文'.repeat(3000),'短\n'.repeat(110),'a'.repeat(8193)]){
    assert.equal(drawBookmark(canvas,{text,hero,theme:1,type:2,size:2}),false);
  }
  assert.equal(drawBookmark(canvas,{text:'山'.repeat(1200),hero,form:2}),false);
  assert.deepEqual(lines,[]);
});
