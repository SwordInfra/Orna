import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
test('full records view uses shared page, panel and violet control tokens with divider-only rows',async()=>{
  const css=await readFile('src/styles.css','utf8');
  assert.match(css, /--record-canvas:\s*var\(--bg\)/);
  assert.match(css, /--record-panel:\s*var\(--card\)/);
  assert.match(css, /--record-control:\s*var\(--accent-pale\)/);
  assert.match(css,/\.library #view-records:not\(\[hidden\]\)\s*\{[^}]*background:\s*var\(--record-panel\)[^}]*border:\s*1px solid var\(--line\)/);
  for(const selector of ['.record-rows','.record-row']){
    const rule=css.match(new RegExp('\\.library #view-records '+selector.replace('.','\\.')+'\\s*\\{([^}]+)\\}'));
    assert.ok(rule,selector);
    assert.match(rule[1],/background:\s*transparent/);
    assert.match(rule[1],/border-radius:\s*0/);
  }
  assert.match(css,/\.library #view-records \.record-row\s*\{[^}]*border-bottom:\s*1px solid var\(--line\)/);
  assert.match(css,/\.library #view-records :is\(\.record-read,\.reading-status-menu summary,\.category-trigger\)\s*,[\s\S]*?\{[^}]*background:\s*var\(--record-control\)[^}]*border-color:\s*var\(--accent-border\)/);
  assert.match(css,/\.library:has\(:is\(#view-records,#view-activity\):not\(\[hidden\]\)\) \.library-tabs \.top-tab.active\s*\{[^}]*background:\s*var\(--record-control\)/);
});

test('record Read and status use equal intrinsic grid tracks and more menu expands only for category editing',async()=>{
  const css=await readFile('src/styles.css','utf8');
  assert.match(css,/\.library #view-records \.row-actions\s*\{[^}]*grid-template-columns:\s*1fr 1fr 33px/);
  assert.match(css,/\.library #view-records \.record-more-menu \.reading-menu-panel\s*\{[^}]*width:\s*160px/);
  assert.match(css,/\.library #view-records \.record-more-menu \.reading-menu-panel:has\(\.inline-category:not\(\[hidden\]\)\)\s*\{[^}]*width:\s*220px/);
});
