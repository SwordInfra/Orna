import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { JSDOM } from 'jsdom';

test('extension headers link the entire Orna brand to its product page in a new tab', async () => {
  for (const page of ['library', 'popup', 'account']) {
    const html = await readFile(new URL('../src/'+page+'.html', import.meta.url), 'utf8');
    const { document } = new JSDOM(html).window;
    const brand = document.querySelector('header .brand');
    assert.equal(brand.tagName, 'A', page);
    assert.equal(brand.href, 'https://swordlab.dev/products/orna/', page);
    assert.equal(brand.target, '_blank', page);
    assert.ok(brand.relList.contains('noopener'), page);
    assert.ok(brand.relList.contains('noreferrer'), page);
    assert.equal(brand.querySelector('strong').textContent, 'Orna', page);
    assert.ok(brand.querySelector('img.brand-icon'), page);
  }
});
