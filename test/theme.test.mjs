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
  const light=css.match(/:root\s*\{([^}]+)\}/)[1];
  const tokens=Object.fromEntries([...light.matchAll(/--([\w-]+):\s*#([a-f\d]{6})\s*;/gi)].map(m=>[m[1],rgb(m[2])]));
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

test('dark theme keeps body, labels, primary actions and error messages readable',async()=>{
  const css=await readFile('src/styles.css','utf8');
  const dark=css.match(/:root\[data-theme="dark"\]\s*\{([^}]+)\}/)[1];
  const tokens=Object.fromEntries([...dark.matchAll(/--([\w-]+):\s*#([a-f\d]{6})\s*;/gi)].map(m=>[m[1],rgb(m[2])]));
  const contrast=(a,b)=>{const [x,y]=[luminance(a),luminance(b)].sort((x,y)=>y-x);return (x+.05)/(y+.05);};
  for(const [fg,bg] of [['ink','bg'],['ink','card'],['muted','card'],['accent-dark','accent-pale'],['error-text','error-bg'],['success','success-bg'],['danger','card']]){
    assert.ok(contrast(tokens[fg],tokens[bg])>=4.5,fg+' on '+bg);
  }
  assert.ok(contrast([255,255,255],tokens['primary-fill'])>=4.5);
  assert.ok(contrast([255,255,255],tokens['primary-gradient'])>=4.5);
});


test('light palette separates the lavender canvas, white cards and stronger branded selection',async()=>{
  const css=await readFile('src/styles.css','utf8');
  const light=css.match(/:root\s*\{([^}]+)\}/)[1];
  const tokens=Object.fromEntries([...light.matchAll(/--([\w-]+):\s*(#[a-f\d]{6})\s*;/gi)].map(m=>[m[1],m[2]]));
  assert.equal(tokens.card,'#ffffff');
  assert.equal(tokens['primary-fill'],'#7952c8');
  assert.equal(tokens['primary-fill'],tokens.accent);
  const contrast=(a,b)=>{const [x,y]=[luminance(rgb(a.slice(1))),luminance(rgb(b.slice(1)))].sort((x,y)=>y-x);return (x+.05)/(y+.05);};
  assert.ok(contrast(tokens.bg,tokens.card)>=1.12 && contrast(tokens.bg,tokens.card)<=1.22,'canvas should be subtly separated from white cards, not a saturated purple field');
  const canvas=rgb(tokens.bg.slice(1));
  assert.ok(Math.max(...canvas)-Math.min(...canvas)<=10,'large canvas must be a near-neutral gray-violet');
  assert.ok(contrast(tokens['popup-bg'],tokens.card)>=1.07 && contrast(tokens['popup-bg'],tokens.card)<=1.16,'secondary surfaces should retain a soft tint');
  assert.ok(contrast(tokens.muted,tokens.bg)>=4.5,'muted text on the deeper canvas');
  assert.ok(contrast(tokens['accent-dark'],tokens['accent-soft'])>=4.5);
  assert.ok(contrast(tokens['primary-fill'],tokens.card)>=4.5);
});
