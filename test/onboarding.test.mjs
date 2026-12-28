import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {showOnboarding} from '../src/onboarding.mjs';
import {setLocale} from '../src/i18n.mjs';

function mount(ctx, options = {}) {
  const dom = new JSDOM('<html data-theme="light"><body><main>Real library</main></body></html>', {
    url: 'https://example.test/src/library.html'
  });
  ctx.after(() => { dom.window.close(); setLocale('zh-CN'); });
  const {document: doc, HTMLDialogElement} = dom.window;
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new dom.window.Event('close'));
  };
  let dismissed = 0;
  const dialog = showOnboarding({doc, onDismiss: () => dismissed++, ...options});
  const $ = selector => dialog.querySelector(selector);
  const click = action => {
    const target = $('[data-a="' + action + '"]');
    assert.ok(target && !target.disabled, action);
    target.click();
  };
  return {doc, dialog, $, click, dismissed: () => dismissed};
}

for (const [signedIn, entry, title] of [[false, 'expand', '我的记录'], [true, 'openAll', '最近阅读']]) {
  test('practice opening the full library via ' + entry + ' and returning to a saved page', ctx => {
    const {doc, dialog, $, click, dismissed} = mount(ctx, {signedIn});
    assert.equal(dialog.open, true);
    assert.equal(dialog.querySelectorAll('.stepbtn').length, 4);
    click('pin');
    click('orna');
    click('choose');
    click('cat1');
    click('save');
    assert.match($('.current').textContent, /打开完整插件页/);
    assert.ok($('.expandShelf.aim'));
    assert.equal($('.pfoot'), null);
    if (entry === 'openAll') {
      click('recordsTab');
      assert.ok($('.expandShelf.aim'));
      assert.equal($('.pfoot button.aim').textContent, '打开完整书架');
    }
    click(entry);
    assert.match($('.dTitle').textContent, new RegExp(title));
    click('read');
    assert.equal($('.pnum').textContent, '12');
    click('again');
    assert.ok($('.demoBook'));
    click('prev');
    click('next');
    click('next');
    assert.equal(dismissed(), 1);
    assert.equal(dialog.isConnected, false);
    assert.equal(doc.body.textContent, 'Real library');
    assert.equal(doc.defaultView.localStorage.length, 0);
  });
}

test('replay starts fresh, appearance and browser selection stay inside the tour', ctx => {
  const {doc, dialog, $, click, dismissed} = mount(ctx);
  $('#theme').click();
  assert.equal(doc.documentElement.dataset.theme,'light');
  $('#engine').click();
  click('Edge');
  assert.ok($('.current [data-i=eyeoff]'));
  click('step1');
  click('recordsTab');
  assert.ok($('.no-record'));
  click('openAll');
  assert.ok($('.dEmpty'));
  click('step1');
  click('skip');
  assert.equal(dismissed(), 1);
  assert.equal(dialog.isConnected, false);
  const next = showOnboarding({doc});
  assert.ok(next.querySelector('[data-a=pin]'));
  next.querySelector('#dismiss').click();
  assert.equal(next.isConnected, false);
});

test('localized step names and shortcut navigation work with the keyboard', ctx => {
  setLocale('en');
  const {dialog, $, doc} = mount(ctx);
  for (const key of ['ArrowRight','ArrowRight','ArrowRight','ArrowLeft']) {
    dialog.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown',{bubbles:true,key}));
  }
  assert.equal($('.current button').dataset.a, 'step2');
  assert.match($('.current').textContent, /open/i);
  assert.ok(!/[\u4e00-\u9fff]/.test($('#copy').textContent));
  assert.ok($('.current svg'));
  dialog.dispatchEvent(new doc.defaultView.Event('cancel', {cancelable:true}));
  assert.equal(dialog.isConnected, false);
});
