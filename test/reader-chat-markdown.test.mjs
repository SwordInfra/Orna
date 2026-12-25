import {test} from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {renderAnswer} from '../src/reader/chat-markdown.mjs';

function render(t,source){
  const {window}=new JSDOM('<article></article>');
  t.after(()=>window.close());
  const answer=window.document.querySelector('article');
  renderAnswer(answer,source);
  return answer;
}
test('renders assistant Markdown including tables, lists, inline code, quotes, math and safe links',t=>{
  const answer=render(t,[
    '## 标题','','1. **粗体**','2. *emphasis* and `a_b`','',
    '> 引用','','| col | value |','|---|---:|','| 文本 | $x^2$ |','',
    '[paper](https://example.com/paper.pdf)'
  ].join('\n'));
  assert.equal(answer.querySelector('h2').textContent,'标题');
  assert.equal(answer.querySelector('ol strong').textContent,'粗体');
  assert.equal(answer.querySelector('ol em').textContent,'emphasis');
  assert.equal(answer.querySelector('li code').textContent,'a_b');
  assert.equal(answer.querySelector('blockquote p').textContent,'引用');
  assert.ok(answer.querySelector('tbody td math'));
  const link=answer.querySelector('a');
  assert.equal(link.href,'https://example.com/paper.pdf');
  assert.equal(link.target,'_blank');
  assert.match(link.rel,/noreferrer/);
});

test('model content cannot embed HTML, images, local navigation or script URLs',t=>{
  const answer=render(t,[
    '<img src=x>Answer','<script>not a script</script>',
    '![picture](https://example.com/image.png)',
    '[a](javascript:alert%281%29) [b](data:text/html,test) [c](file:///private.pdf)',
    '[d](/src/library.html) [e](//example.org) [f](chrome-extension://id/settings)',
    '<a href="https://other.example">test</a>',
    '```html" data-action="bad','<script>code</script>','```'
  ].join('\n'));
  assert.equal(answer.querySelector('script,img,iframe,a,svg,[data-action],[onerror]'),null);
  assert.match(answer.textContent,/<img src=x>Answer/);
  assert.equal(answer.querySelector('pre code').textContent.trim(),'<script>code</script>');
});

test('copy uses the literal highlighted code and a stable block survives streaming',async t=>{
  const source='```js\nconst value = 1 < 2;\n```\n\n';
  const answer=render(t,source+'next');
  assert.ok(answer.querySelector('pre .hljs-keyword'));
  const button=answer.querySelector('.chat-copy-code');
  let copied;
  Object.defineProperty(answer.ownerDocument.defaultView.navigator,'clipboard',{value:{writeText:async value=>{copied=value;}}});
  renderAnswer(answer,source+'next paragraph');
  assert.equal(answer.querySelector('.chat-copy-code'),button);
  button.click();await Promise.resolve();
  assert.equal(copied.trim(),'const value = 1 < 2;');
  assert.doesNotMatch(copied,/hljs|<span/);
});

test('unrecognized languages and unfinished fences remain readable',t=>{
  const answer=render(t,'```nonexistent\n1 < 2\n');
  assert.match(answer.querySelector('pre code').textContent,/1 < 2/);
  renderAnswer(answer,'```nonexistent\n1 < 2\n```\n\n**done**');
  assert.equal(answer.querySelector('strong').textContent,'done');
});
