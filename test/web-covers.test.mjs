import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { coverTheme, renderWebFallback, extractCoverCandidates } from '../src/web-covers.mjs';

test('domain palette is stable, title is rendered as text, no remote image is loaded', () => {
  const document = new JSDOM('<div id="cover"></div>').window.document;
  const book = {url:'https://www.example.org/article', title:'<img src=x> 中文标题'};
  assert.deepEqual(coverTheme(book.url), coverTheme('https://example.org/other'));
  renderWebFallback(book, document.querySelector('#cover'));
  assert.equal(document.querySelector('img'), null);
  assert.match(document.querySelector('#cover').textContent, /<img src=x> 中文标题/);
  assert.match(document.querySelector('#cover').textContent, /example.org/);
});

test('share images precede article images; decorative, invalid and duplicate URLs are excluded', () => {
  const document = new JSDOM('').window.document;
  const html = `<meta property="og:image" content="/hero.png"><meta name="twitter:image" content="https://cdn.example.org/social.jpg"><link rel="icon" href="/favicon.png"><img src="/ad.jpg"><article><img src="/tiny.png" width="24" height="24"><img src="/hero.png"><img data-src="/article.jpg"><img src="javascript:alert(1)"></article>`;
  assert.deepEqual(extractCoverCandidates(html, 'https://example.org/post', document), {
    images:['https://example.org/hero.png','https://cdn.example.org/social.jpg','https://example.org/article.jpg'], icons:['https://example.org/favicon.png']
  });
});

test('pages without declared icons try the conventional site favicon', () => {
  const doc = new JSDOM('').window.document;
  assert.deepEqual(extractCoverCandidates('<title>Plain</title>', 'https://example.org/post', doc), {
    images: [], icons: ['https://example.org/favicon.ico']
  });
});
