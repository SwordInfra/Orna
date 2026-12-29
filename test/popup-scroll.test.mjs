import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('both popup tabs use the same fixed viewport with one scrollable content area',async()=>{
  const css=(await readFile('src/styles.css','utf8')).replace(/\/\*[\s\S]*?\*\//g,'');
  const rules=selector=>[...css.matchAll(/([^{}]+)\{([^{}]+)\}/g)].filter(m=>m[1].trim()===selector).map(m=>m[2]).join('\n');
  const root=rules('html:has(> body.popup)');
  assert.match(root,/overflow:\s*hidden/);
  assert.match(root,/width:\s*420px/);
  assert.match(root,/height:\s*512px/);
  assert.doesNotMatch(root,/\b\d+(?:dvh|vh|vw|svh|lvh)\b/);
  assert.doesNotMatch(css,/html:has\(> body\.popup #view-(?:add|records)[^{]*\{[^}]*\bheight:/);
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

test('Tab within a newly mounted group keeps its destination until the observer catches up',async t=>{
  const {JSDOM}=await import('jsdom');
  const {mountPopupRecords}=await import('../src/popup-records.mjs');
  const {window}=new JSDOM('<main><div id="list"></div></main>');
  const doc=window.document;
  const previous=globalThis.IntersectionObserver;
  // Hold the first observer notification until after keyboard navigation.
  globalThis.IntersectionObserver=class {observe(){} disconnect(){}};
  t.after(()=>{
    if(previous)globalThis.IntersectionObserver=previous;
    else delete globalThis.IntersectionObserver;
    window.close();
  });
  const list=doc.querySelector('#list');
  const dispose=mountPopupRecords(list,Array.from({length:20},(_,i)=>i),()=>{
    const row=doc.createElement('article');
    row.className='compact-record';
    row.append(doc.createElement('button'),doc.createElement('button'));
    return row;
  },()=>{});
  const last=list.firstChild.lastChild.lastChild;
  last.focus();
  const [from,to]=list.lastChild.firstChild.children;
  // Chromium can run a microtask between focusout and focusin while
  // activeElement is still the document body.
  from.dispatchEvent(new window.FocusEvent('focusout',{bubbles:true,relatedTarget:to}));
  await Promise.resolve();
  assert.ok(to.isConnected);
  to.focus();
  assert.equal(doc.activeElement,to);
  to.blur();
  await Promise.resolve();
  assert.equal(to.isConnected,false);
  dispose();
});
