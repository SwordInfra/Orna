import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const rgb = hex => hex.match(/../g).map(s => parseInt(s,16));
const purple = ([r,g,b]) => r > g && b > g && b >= r;
function luminance(color) {
  return color.map(x => { const s=x/255; return s<=.04045?s/12.92:((s+.055)/1.055)**2.4; })
    .reduce((sum,x,i)=>sum+x*[.2126,.7152,.0722][i],0);
}
test('one purple brand palette controls all application chrome and preserves contrast',async()=>{
  const css=await readFile('src/styles.css','utf8');
  const tokens=Object.fromEntries([...css.matchAll(/--([\w-]+):\s*#([a-f\d]{6})\s*;/gi)].map(m=>[m[1],rgb(m[2])]));
  for(const name of ['accent','accent-dark','accent-pale','bg','ink','muted','line','accent-border','accent-focus']){
    assert.ok(tokens[name],name);
    assert.ok(purple(tokens[name]),name+' should be violet');
  }
  const contrast=(a,b)=>{const [x,y]=[luminance(a),luminance(b)].sort((x,y)=>y-x);return (x+.05)/(y+.05);};
  assert.ok(contrast(tokens.accent,[255,255,255])>=4.5,'primary button text');
  assert.ok(contrast(tokens['accent-dark'],tokens['accent-pale'])>=4.5,'selected filter text');
  assert.ok(contrast(tokens.ink,tokens.bg)>=4.5,'body text');
  assert.ok(contrast(tokens.muted,tokens.bg)>=4.5,'secondary text');
  assert.doesNotMatch(css,/--blue\b/);
  assert.doesNotMatch(css,/#(?:437bc9|2f65b1|edf4fe|f6f9fe|203552|d5e3f5|b5ccef)\b/i);
});
