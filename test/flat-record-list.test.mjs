import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
test('full records view uses a single theme-aware canvas with divider-only rows',async()=>{
  const css=await readFile('src/styles.css','utf8');
  assert.match(css, /--record-canvas:\s*#fff\b/);
  assert.match(css, /:root\[data-theme="dark"\]\s*\{[^}]*--record-canvas:\s*var\(--bg\)/);
  for(const selector of ['.record-rows','.record-row']){
    const rule=css.match(new RegExp('\\.library #view-records '+selector.replace('.','\\.')+'\\s*\\{([^}]+)\\}'));
    assert.ok(rule,selector);
    assert.match(rule[1],/background:\s*transparent/);
    assert.match(rule[1],/border-radius:\s*0/);
  }
  assert.match(css,/\.library #view-records \.record-row\s*\{[^}]*border-bottom:\s*1px solid var\(--line\)/);
  assert.match(css,/\.library #view-records \.record-read\s*\{[^}]*background:\s*transparent/);
});
