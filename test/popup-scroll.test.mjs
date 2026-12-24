import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('popup viewport is bounded and only its main content scrolls without visible scrollbars',async()=>{
  const css=(await readFile('src/styles.css','utf8')).replace(/\/\*[\s\S]*?\*\//g,'');
  const rules=selector=>[...css.matchAll(/([^{}]+)\{([^{}]+)\}/g)].filter(m=>m[1].trim()===selector).map(m=>m[2]).join('\n');
  const root=rules('html:has(> body.popup)');
  assert.match(root,/overflow:\s*hidden/);
  assert.match(root,/width:\s*420px/);
  assert.match(root,/height:\s*430px/);
  assert.doesNotMatch(root,/\b\d+(?:dvh|vh|vw|svh|lvh)\b/);
  const expanded=rules('html:has(> body.popup #view-records:not([hidden])),\nhtml:has(> body.popup .about-dialog[open])');
  assert.match(expanded,/height:\s*580px/);
  const popup=rules('.popup');
  assert.match(popup,/width:\s*420px/);
  assert.match(popup,/height:\s*100%/);
  assert.match(popup,/max-height:\s*100dvh/);
  assert.match(popup,/overflow:\s*hidden/);
  const main=rules('.popup main');
  assert.match(main,/overflow-y:\s*auto/);
  assert.match(main,/min-height:\s*0/);
  assert.doesNotMatch(main,/max-height:/);
  assert.match(main,/scrollbar-width:\s*none/);
  const list=rules('.compact-records');
  assert.doesNotMatch(list,/overflow-y:\s*auto|max-height:/);
});

test('a burst of cover changes during first load only requests one follow-up snapshot', async()=>{
  const {coalesceRefresh} = await import('../src/popup-records.mjs');
  const gate = Promise.withResolvers();
  let calls = 0;
  const refresh = coalesceRefresh(async()=>{
    calls++;
    if (calls === 1) await gate.promise;
  });
  const requests = Array.from({length:100},()=>refresh());
  assert.equal(calls,1);
  gate.resolve();
  await Promise.all(requests);
  assert.equal(calls,2);
  await refresh();
  assert.equal(calls,3);
});

test('a failed list read does not block later refreshes', async()=>{
  const {coalesceRefresh} = await import('../src/popup-records.mjs');
  let calls = 0;
  const refresh = coalesceRefresh(async()=>{if(++calls === 1) throw Error('read failed');});
  await assert.rejects(refresh(),/read failed/);
  await refresh();
  assert.equal(calls,2);
});
