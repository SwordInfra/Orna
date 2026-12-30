import test from 'node:test';
import assert from 'node:assert/strict';
import {drawBookmark} from './bookmark.mjs';

// A fixed-width surface makes the wrapping limits independent of installed fonts.
function paper(){
  const lines=[],other=[];
  const context={
    measureText:value=>({width:[...value].length*52}),
    fillText(value,x){(x===116?lines:other).push(value);},
    strokeRect(){},fillRect(){},save(){},restore(){},drawImage(){},
    beginPath(){},rect(){},roundRect(){},clip(){},
    createLinearGradient:()=>({addColorStop(){}}),
  };
  return {canvas:{getContext:()=>context},lines,other};
}
test('long bookmark preserves every line and grapheme, without leaking a link as the book title',()=>{
  const {canvas,lines,other}=paper();
  const text='山'.repeat(15)+'👩‍💻e\u0301'+'。'.repeat(40)+'\n\n'+'小舟'.repeat(310);
  const options={text,style:1,size:1,type:0,title:'https://example.invalid/private.pdf'};
  assert.ok(drawBookmark(canvas,options));
  assert.ok(canvas.height>2100&&canvas.height<=8192);
  assert.equal(lines.join(''),text.replaceAll('\n',''));
  assert.ok(lines.includes('')&&lines.some(line=>line.includes('👩‍💻e\u0301')));
  assert.ok(lines.every(line=>[...line].length<=17));
  assert.deepEqual(other,['“','Orna']);
});
test('a bookmark outside the export budget offers reselection instead of clipping the excerpt',()=>{
  const {canvas,lines}=paper();
  for(const text of ['文'.repeat(3000),'短\n'.repeat(110),'a'.repeat(8193)]){
    assert.equal(drawBookmark(canvas,{text,style:1,type:2,size:2}),false);
  }
  assert.deepEqual(lines,[]);
});
