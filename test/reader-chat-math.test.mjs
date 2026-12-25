import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import MarkdownIt from '../vendor/chat/markdown.mjs';
import {chatMath} from '../src/reader/chat-math.mjs';

const md=new MarkdownIt({html:false}).use(chatMath);
const render=source=>JSDOM.fragment(md.render(source));

test('inline dollar and parenthesized math render alongside Markdown text',()=>{
  const doc=render('概率 $p_i$，**期望** \\(\\frac{a}{b}\\)。');
  assert.equal(doc.querySelectorAll('.chat-math-inline math').length,2);
  assert.ok(doc.querySelector('msub'));
  assert.ok(doc.querySelector('mfrac'));
  assert.equal(doc.querySelector('strong').textContent,'期望');
});

test('display math supports adjacent paragraphs, multiple lines and both delimiters',()=>{
  const doc=render('Result\n$$x^2$$\nNext\n\\[\n\\sum_{i=1}^n\nx_i\n\\]\nDone');
  assert.equal(doc.querySelectorAll('.chat-math-block math[display="block"]').length,2);
  assert.equal(doc.querySelector('p .chat-math-block'),null);
  assert.match(doc.textContent,/Next/);
  assert.match(doc.textContent,/Done/);
});

test('prices, escaped delimiters, inline code and fences remain text',()=>{
  const source='Costs $5, $10 or $20.00. \\$x$ and `$x$`\n\n~~~tex\n$$x$$\n\\(y\\)\n~~~';
  const doc=render(source);
  assert.equal(doc.querySelector('math'),null);
  assert.match(doc.textContent,/Costs \$5, \$10 or \$20\.00/);
  assert.equal(doc.querySelector('pre code').textContent,'$$x$$\n\\(y\\)\n');
});

test('partial, invalid and excessive expressions degrade to readable text',()=>{
  for(const source of ['$x + 1','\\(x + 1','$$x + 1','\\[\nx + 1','$\\unknowncommand{a}$','$'+'x'.repeat(5000)+'$']){
    const doc=render(source);
    assert.equal(doc.querySelector('math'),null);
    assert.equal(doc.textContent.trim(),source);
  }
});

test('model math cannot activate external resources or HTML',()=>{
  for(const source of ['$\\href{https://example.org}{text}$','$\\includegraphics{https://example.org}$',
    '$\\htmlClass{secret}{x}$','$\\text{<img src=x>}$','$\\unknown{<script>alert(1)</script>}$']){
    const doc=render(source);
    assert.equal(doc.querySelector('script,img,a,[href],[src],.secret'),null);
  }
});

test('an incomplete display equation cannot consume a following code fence',()=>{
  const doc=render('$$\n~~~tex\n$$z$$\n~~~');
  assert.equal(doc.querySelector('pre code').textContent,'$$z$$\n');
});

test('internal TeX references and recursive macros fall back to literal text',()=>{
  for(const source of ['$\\ref{hi}$','$\\def\\a{\\a}\\a$']){
    const doc=render(source);
    assert.equal(doc.querySelector('a,math'),null);
    assert.equal(doc.textContent.trim(),source);
  }
});
