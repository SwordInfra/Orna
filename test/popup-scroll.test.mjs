import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('popup viewport is bounded and only its main content scrolls without visible scrollbars',async()=>{
  const css=(await readFile('src/styles.css','utf8')).replace(/\/\*[\s\S]*?\*\//g,'');
  const rules=selector=>[...css.matchAll(/([^{}]+)\{([^{}]+)\}/g)].filter(m=>m[1].trim()===selector).map(m=>m[2]).join('\n');
  const root=rules('html:has(> body.popup)');
  assert.match(root,/overflow:\s*hidden/);
  const popup=rules('.popup');
  assert.match(popup,/max-height:\s*min\(580px,\s*100dvh\)/);
  assert.match(popup,/overflow:\s*hidden/);
  const main=rules('.popup main');
  assert.match(main,/overflow-y:\s*auto/);
  assert.match(main,/min-height:\s*0/);
  assert.doesNotMatch(main,/max-height:/);
  assert.match(main,/scrollbar-width:\s*none/);
  const list=rules('.compact-records');
  assert.doesNotMatch(list,/overflow-y:\s*auto|max-height:/);
});
