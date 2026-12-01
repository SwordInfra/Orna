import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

test('popup category label is emphasized in the existing horizontal picker row', async () => {
  const [css, html] = await Promise.all([
    readFile('src/styles.css','utf8'), readFile('src/popup.html','utf8')
  ]);
  const label = css.match(/\.compact-category-row > span\s*\{([^}]+)\}/)?.[1];
  assert.ok(label);
  assert.match(label, /color:\s*var\(--accent-dark\)/);
  assert.match(label, /font-size:\s*14px/);
  assert.match(label, /font-weight:\s*600/);
  assert.match(css, /\.compact-category-row\s*\{[^}]*grid-template-columns:\s*70px minmax\(0,1fr\)/);
  assert.match(html, /<span id="category-label">类别<\/span>\s*<div id="add-category-picker" aria-labelledby="category-label">/);
});
