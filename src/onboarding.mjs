import { browserKind } from './browser/identity.mjs';
import { t, localizeStatic } from './i18n.mjs';
import { icon, logo, cursor } from './onboarding-icons.mjs';
const guideMarkup = `<dialog id="intro" aria-labelledby="title" aria-describedby="introDesc">
 <div class="guide">
  <div class="backdrop" aria-hidden="true"><svg id="lines" preserveAspectRatio="none" viewBox="0 0 1440 900"></svg></div>
  <div class="guidebar">
    <div class="engines"><button class="engine" id="engine" aria-expanded="false" aria-controls="engineMenu"></button><div id="engineMenu" class="enginemenu show" hidden></div></div>
    <button class="theme" id="theme"></button>
    <span class="divider"></span>
    <button class="round" id="dismiss" aria-label="关闭使用引导" title="关闭使用引导"></button>
  </div>
  <main class="main" id="main">
    <section class="copy" id="copy" aria-label="首次使用引导"></section>
    <figure class="stage" aria-label="浏览器操作演示，不会更改浏览器或书架">
      <div class="viewport" id="box"><div class="browser" id="browser"></div></div>
      <figcaption class="hint" id="hint" aria-live="polite"></figcaption>
    </figure>
  </main>
 </div>
</dialog>`;
// The walkthrough owns only its shadow tree and an in-memory sample book.
// No record, account, permission or browser action is invoked by the illustration.
export function showOnboarding({ signedIn: signed = false, onDismiss = () => {}, doc = document } = {}) {
  const existing = doc.querySelector('orna-onboarding')?.shadowRoot?.querySelector('dialog[open]');
  if (existing) return existing;
  const win = doc.defaultView;
  const host = doc.createElement('orna-onboarding');
  const root = host.attachShadow({ mode: 'open' });
  const $ = (id) => root.getElementById(id);
  const css = doc.createElement('link');
  css.rel = 'stylesheet';
  css.href = new URL('./onboarding.css', import.meta.url).href;
  // Only packaged templates, fixed demo data and bundled translations enter this tree.
  root.innerHTML = guideMarkup;
  root.prepend(css);
  const dialog = $('intro');
  const brand =
    '<div class="brand">' + logo(33) + '<div><strong>Orna</strong><small>YOUR READING SPACE</small></div></div>';
  let step = 0,
    engine = browserKind(win.navigator.userAgent) === 'edge' ? 'Edge' : 'Chrome';
  let dark = doc.documentElement.dataset.theme === 'dark';
  let pin = false,
    menu = true,
    pop = '',
    saved = false,
    read = false,
    cat = '未分类',
    choose = false;
  const edge = () => engine === 'Edge';
  const page = t('第 {0} / {1} 页', 12, 36);
  const categories = ['未分类', '艺术设计', '文学随笔', '旅行'];
  const detail = (key, ...icons) => t(key).replaceAll('{icon}', () => icons.shift());
  $('lines').innerHTML = Array.from({ length: 13 }, (_, i) =>
    `<path d="M${592 + i * 21} 960 C ${870 + i * 16} ${638 + i * 14} ${1220 + i * 9} ${930 - i * 20} 1520 ${405 - i * 15}"/>`
  ).join('');
  function btn(a, txt, cls = '', label = '', attrs = '') {
    return (
      '<button data-a="' +
      a +
      '" class="' +
      cls +
      '" ' +
      (label ? 'aria-label="' + label + '" title="' + label + '"' : '') +
      ' ' +
      attrs +
      '>' +
      txt +
      '</button>'
    );
  }
  function setTheme() {
    host.dataset.theme = dark ? 'dark' : 'light';
    $('theme').innerHTML = icon(dark ? 'sun' : 'moon');
    $('theme').title = dark ? t('切换到浅色模式') : t('切换到深色模式');
    $('theme').setAttribute('aria-label', $('theme').title);
  }
  function renderEngine() {
    $('engine').innerHTML = icon(engine) + engine + icon('chev');
    $('engine').setAttribute('aria-label', t('切换演示浏览器，当前为 {0}', engine));
    $('engineMenu').innerHTML = ['Chrome', 'Edge']
      .map((n) => btn(n, icon(n) + n + (n === engine ? icon('check') : ''), 'choice'))
      .join('');
  }
  function stepBody() {
    const pinInfo = edge()
      ? detail(
          '打开浏览器右上角的 {icon} 扩展，<br>点击 Orna 旁的 {icon}，让图标常驻工具栏。',
          icon('puzzle'),
          icon('eyeoff'),
        )
      : detail('打开浏览器右上角的 {icon} 扩展程序，<br>再点击 Orna 旁的 {icon} 图钉。', icon('puzzle'), icon('pin'));
    const steps = [
      [t('将 Orna 固定到工具栏'), pinInfo],
      [
        t('添加第一本 PDF'),
        detail('打开 PDF，点击工具栏的 {icon} Orna，<br>选择<b>「添加到书架」</b>。网页也能这样收藏。', logo()),
      ],
      [
        t('打开完整插件页'),
        detail('点击弹窗右上角的 {icon}，或在「我的记录」<br>底部点击<b>「打开完整书架」</b>。', icon('expand')),
      ],
      [
        t('从书架继续阅读'),
        signed
          ? t('在「阅读足迹」的「最近阅读」中，<br>点击书名，回到上次读到的那一页。')
          : t('在<b>「我的记录」</b>中点击封面或书名，<br>就能回到上次读到的那一页。'),
      ],
    ];
    const welcome = t('欢迎使用 Orna').replace('Orna', '<em>Orna</em>');
    const intro =
      '<div class="intro"><h1 id="title" tabindex="-1" autofocus>' +
      welcome +
      '</h1><p class="lead" id="introDesc">' +
      t('把 PDF 加入书架，下次打开就能接着读。') +
      '</p></div>';
    const list = steps
      .map(([title, copy], index) => {
        const current = index === step,
          past = index < step;
        const number = '<span class="dot">' + (past ? icon('check') : index + 1) + '</span>';
        const button = btn(
          'step' + index,
          number + '<b>' + title + '</b>',
          'stepbtn',
          t('第 {0} 步，{1}', index + 1, title),
          current ? 'aria-current="step"' : '',
        );
        return (
          '<li class="step ' +
          (current ? 'current' : past ? 'past' : '') +
          '">' +
          button +
          (current ? '<p class="detail show">' + copy + '</p>' : '') +
          '</li>'
        );
      })
      .join('');
    const last = step === steps.length - 1;
    const actions =
      btn('next', (last ? t('完成引导') : t('下一步')) + icon(last ? 'check' : 'right'), 'primary') +
      (step ? btn('prev', icon('left') + t('上一步'), 'textbtn') : '') +
      (!last ? btn('skip', t('跳过引导'), 'textbtn') : '');
    return (
      intro +
      '<ol class="steps">' +
      list +
      '</ol><p id="portable" class="detail">' +
      steps[step][1] +
      '</p><div class="actions">' +
      actions +
      '</div>'
    );
  }
  function bar() {
    const full = step === 3 && !read;
    const hot = step < 3 && pin && !menu && !pop;
    const name = full ? 'Orna · ' + (signed ? t('阅读足迹') : t('我的记录')) : '山水之间';
    const address = full ? name : 'example.org/shanshui.pdf';
    return (
      '<div class="tabs"><div class="dots"><i></i><i></i><i></i></div><div class="tab">' +
      logo(17) +
      name +
      icon('close') +
      '</div>' +
      icon('plus') +
      '</div>' +
      '<div class="toolbar">' +
      icon('left') +
      '<span style="opacity:.4">' +
      icon('right') +
      '</span>' +
      icon('refresh') +
      '<div class="address">' +
      icon('sliders') +
      address +
      icon('star') +
      '</div>' +
      '<div class="tools">' +
      (pin
        ? btn('orna', logo(22) + (hot ? cursor : ''), 'round ' + (pop ? 'open' : hot ? 'aim' : ''), t('打开 Orna'))
        : '') +
      btn(
        'menu',
        icon('puzzle') + (!menu && !pin ? cursor : ''),
        'round ' + (menu ? 'open' : !pin ? 'aim' : ''),
        edge() ? t('扩展') : t('扩展程序'),
      ) +
      '</div><span class="split"></span>' +
      icon(edge() ? 'hmore' : 'more') +
      '</div>'
    );
  }

  function extensionMenu() {
    const n = edge() ? t('扩展') : t('扩展程序');
    return (
      '<section class="extensions show"><div class="exthead">' +
      n +
      btn('menu', icon('close'), 'round', t('收起{0}', n)) +
      '</div>' +
      '<div class="extrow">' +
      logo(28) +
      'Orna' +
      btn(
        'pin',
        icon(edge() ? (pin ? 'eye' : 'eyeoff') : 'pin') + (!pin ? cursor : ''),
        'round ' + (pin ? '' : 'aim'),
        pin ? t('从工具栏取消固定') : edge() ? t('在工具栏中显示') : t('固定到工具栏'),
      ) +
      icon(edge() ? 'hmore' : 'more') +
      '</div><div class="manage">' +
      icon('gear') +
      t('管理{0}', n) +
      icon('upRight') +
      '</div></section>'
    );
  }
  function addForm() {
    const preview =
      '<div class="preview"><span class="slabel">' +
      icon('pdf') +
      '在线 PDF</span><b>山水之间</b><span class="domain">' +
      icon('web') +
      'example.org</span></div>';
    const options =
      '<div class="categories">' +
      categories
        .map((v, i) => btn('cat' + i, t(v) + (v === cat ? icon('check') : ''), v === cat ? 'selected' : ''))
        .join('') +
      '</div>';
    return (
      '<div class="addform">' +
      (choose ? options : preview) +
      btn(
        'choose',
        icon('folder') + '分类书架<b>' + t(cat) + '</b>' + icon('chev'),
        'cat',
        t('更改演示分类'),
        'aria-expanded="' + choose + '"',
      ) +
      btn(
        'save',
        saved ? icon('check') + '已添加到书架' : icon('mark') + '添加到书架' + (choose ? '' : cursor),
        'add ' + (choose || saved ? '' : 'aim'),
        '',
        saved ? 'disabled' : '',
      ) +
      '<div class="mode">' +
      icon('link') +
      '添加其他链接</div></div>'
    );
  }
  function sampleFilters() {
    return '<div class="filters"><span>全部<small>1</small></span><span>未读<small>0</small></span><span>阅读中<small>1</small></span><span>已读完<small>0</small></span></div>';
  }
  function records() {
    const openAll =
      '<div class="pfoot">' +
      btn('openAll', icon('records') + '打开完整书架' + icon('upRight'), step === 2 ? 'aim' : '', '打开完整书架') +
      '</div>';
    if (!saved)
      return (
        '<div class="no-record">' +
        icon('records') +
        '<p>还没有阅读记录</p>' +
        btn('addTab', '返回添加记录', 'return') +
        '</div>' +
        openAll
      );
    const item =
      '<span class="coverthumb"><span>山水之间</span></span><span><span class="rname">山水之间</span><span class="rmeta">' +
      page +
      ' · ' +
      t('刚刚') +
      '</span></span><span class="rstatus">阅读中</span>' +
      icon('hmore');
    return sampleFilters() + btn('read', item, 'coverrow', t('继续阅读《山水之间》，第 12 页')) + openAll;
  }
  function popup() {
    const browse = pop === 'records',
      showExpand = step === 2;
    const expand = btn(
      'expand',
      icon('expand') + (showExpand ? cursor : ''),
      'expandShelf' + (showExpand ? ' aim' : ''),
      '打开完整书架',
    );
    return (
      '<section class="popup show"><div class="ph">' +
      brand +
      '<div class="icons">' +
      icon('user') +
      icon('gear') +
      expand +
      '</div></div><div class="pt">' +
      btn('addTab', icon('mark') + '添加记录', browse ? '' : 'active') +
      btn('recordsTab', icon('records') + '我的记录', browse ? 'active' : '') +
      '</div>' +
      (browse ? records() : addForm()) +
      '</section>'
    );
  }
  function sampleLibrary() {
    const head =
      '<header class="dHead">' +
      brand +
      '<span class="dControls">' +
      (signed
        ? icon(dark ? 'sun' : 'moon') + '<span class="profile">O</span>'
        : '<span class="login">登录</span><span>设置</span>') +
      '</span></header>';
    const tabs =
      '<div class="dTabs">' +
      (signed
        ? '<span class="active"><svg viewBox="0 0 24 24"><path d="M3 19h18M5 15l4-5 4 3 6-8M16 5h3v3"/></svg>阅读足迹</span>'
        : '') +
      '<span class="' +
      (signed ? '' : 'active') +
      '">' +
      icon('records') +
      '我的记录</span></div>';
    const tools =
      '<div class="dTools"><span>全部分类' +
      icon('chev') +
      '</span><span>搜索名称或 URL</span><span><svg viewBox="0 0 24 24"><path d="M4 5h1m4 0h12M4 12h1m4 0h12M4 19h1m4 0h12"/></svg><svg viewBox="0 0 24 24"><path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z"/></svg></span></div>';
    const panelTop = signed
      ? '<div class="dTitle">最近阅读<span>查看全部 ' + icon('next') + '</span></div>'
      : '<div class="dTitle">我的记录</div>' + sampleFilters() + tools;
    const info =
      '<span class="dInfo"><b>山水之间</b><small>' +
      (signed ? '阅读中' : t('在线 PDF') + ' · ' + t(cat)) +
      '</small><small>' +
      page +
      '</small></span>';
    const book = btn(
      'read',
      (signed ? '' : '<span class="coverthumb"><span>山水之间</span></span>') +
        info +
        (signed ? '' : '<span class="dContinue">继续阅读</span>' + icon('hmore')) +
        cursor,
      'demoBook aim' + (signed ? ' signedBook' : ''),
      t('继续阅读《山水之间》，第 12 页'),
    );
    const empty = '<div class="dEmpty">暂无阅读记录' + btn('step1', '返回演示，添加第一本 PDF', '') + '</div>';
    return (
      '<div class="fullDemo show">' +
      head +
      tabs +
      '<section class="dPanel">' +
      (saved ? panelTop + book : '<div class="dTitle">' + (signed ? '最近阅读' : '我的记录') + '</div>' + empty) +
      '</section></div>'
    );
  }

  function inside() {
    return (
      '<div class="reader"><div class="readerbar"><div class="readgroup">' +
      logo(22) +
      icon('panel') +
      '</div><div class="readgroup">' +
      icon('previous') +
      '<span class="pnum">12</span>/ 36' +
      icon('next') +
      '<i></i>' +
      icon('minus') +
      '100%' +
      icon('plus') +
      icon('fit') +
      '</div><div class="readgroup">' +
      icon('search') +
      icon('palette') +
      icon('star4') +
      'AI Chat</div></div>' +
      '<div class="page12"><article class="chapter"><small>山水之间  /  卷二</small><h2>暮色入江</h2><p>山的影子落在江面上，比岸上的暮色来得更早。渡口还留着一只小船，帆是旧的，风一吹，便露出一小块褪了色的红。</p><p>我沿石阶走到水边，等那只船慢慢划出两山之间。</p><span class="folio">12</span></article><div class="photo"></div></div></div>'
    );
  }
  function help() {
    if (menu)
      return (
        icon('pointer') +
        (pin ? '演示中已固定 Orna' : edge() ? '点击演示中的眼睛图标，试着显示 Orna' : '点击图中的图钉，试着固定 Orna')
      );
    if (pop === 'add')
      return (
        icon('pointer') +
        (choose
          ? '选一个分类，或保留「未分类」'
          : saved
            ? '已加入书架。点击右上角的展开图标试试'
            : '点击「添加到书架」，试着收藏这本 PDF')
      );
    if (pop === 'records')
      return icon('pointer') + (saved ? '点击任一高亮位置，打开完整插件页' : '还没有记录，回到「添加记录」试试');
    if (read) return icon('check') + '已回到第 12 页' + btn('again', icon('replay') + '再试一次');
    if (step === 3)
      return (
        icon('pointer') + (saved ? '假设上次读到第 12 页，点击书名试试' : '已打开完整插件页。先添加一本 PDF 再试试')
      );
    if (pin || step > 0) return icon('pointer') + '点击演示工具栏上的 Orna 图标';
    return icon('pointer') + '点击演示中的拼图图标，展开扩展菜单';
  }
  function render(copy = true) {
    if (copy) $('copy').innerHTML = stepBody();
    const cover =
      '<div class="pdf" aria-label="示例 PDF《山水之间》"><span class="bookname">山水之间</span><span class="booksub">山川行旅随笔</span><span class="seal">游记</span></div>';
    $('browser').innerHTML =
      bar() +
      (read ? inside() : step === 3 ? sampleLibrary() : cover) +
      (menu ? extensionMenu() : pop ? popup() : '') +
      '<div class="frame"></div>';
    localizeStatic($('browser'));
    $('hint').innerHTML = help();
    localizeStatic($('hint'));
    fit();
  }
  function fit() {
    $('browser').style.transform = 'scale(' + $('box').offsetWidth / 700 + ')';
  }
  function go(n) {
    if (n > 3) return finish();
    step = n;
    menu = n === 0;
    pin = n > 0;
    saved = n >= 2;
    pop = n === 1 ? 'add' : n === 2 ? 'records' : '';
    choose = false;
    read = false;
    if (n === 0) cat = '未分类';
    render();
  }
  function toggleMenu(on) {
    $('engineMenu').hidden = !on;
    $('engine').setAttribute('aria-expanded', String(on));
  }
  $('engine').onclick = () => toggleMenu($('engineMenu').hidden);
  $('theme').onclick = () => {
    dark = !dark;
    setTheme();
  };
  function act(a) {
    if (a === 'Chrome' || a === 'Edge') {
      engine = a;
      toggleMenu(false);
      renderEngine();
      render();
      $('engine').focus({ preventScroll: true });
      return;
    }
    if (a.startsWith('step')) return go(Number(a.slice(-1)));
    if (a === 'next') return go(step + 1);
    if (a === 'prev') return go(step - 1);
    if (a === 'skip') return finish();
    if (a === 'menu') {
      menu = !menu;
      pop = '';
      choose = false;
    }
    if (a === 'pin') {
      if (step > 0) {
        go(0);
        menu = false;
        render(false);
        return;
      }
      pin = !pin;
      menu = false;
    }
    if (a === 'orna') {
      if (step === 0) return go(1);
      menu = false;
      choose = false;
      pop = pop ? '' : step >= 2 ? 'records' : 'add';
    }
    if (a === 'expand' || a === 'openAll') {
      step = 3;
      menu = false;
      pop = '';
      choose = false;
      read = false;
      render();
      return;
    }
    if (a === 'choose') choose = !choose;
    if (a.startsWith('cat')) {
      cat = categories[Number(a.slice(-1))];
      choose = false;
    }
    if (a === 'save') {
      saved = true;
      choose = false;
      step = 2;
      read = false;
      render();
      return;
    }
    if (a === 'recordsTab') {
      pop = 'records';
      choose = false;
      if (saved) step = 2;
      render();
      return;
    }
    if (a === 'again') return go(3);
    if (a === 'addTab') {
      pop = 'add';
      choose = false;
      step = saved ? 2 : 1;
      read = false;
      render();
      return;
    }
    if (a === 'read') {
      pop = '';
      read = true;
      step = 3;
      render();
      return;
    }
    render(false);
  }

  const observer = win.ResizeObserver && new win.ResizeObserver(fit);
  function finish() {
    if (!dialog.open) return;
    dialog.close();
    cleanup();
  }
  function cleanup() {
    if (!host.isConnected) return;
    observer?.disconnect();
    host.remove();
    onDismiss();
  }
  dialog.addEventListener('close', cleanup, { once: true });
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    if (!$('engineMenu').hidden) {
      toggleMenu(false);
      $('engine').focus();
      return;
    }
    finish();
  });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) {
      const box = dialog.getBoundingClientRect();
      if (
        event.clientX < box.left ||
        event.clientX > box.right ||
        event.clientY < box.top ||
        event.clientY > box.bottom
      )
        finish();
      return;
    }
    if (!event.target.closest('.engines')) toggleMenu(false);
    const button = event.target.closest('[data-a]');
    if (!button || button.disabled) return;
    act(button.dataset.a);
    if (!event.detail && dialog.open && !root.activeElement) {
      (dialog.querySelector('button.aim:not(:disabled)') || dialog.querySelector('.current .stepbtn'))?.focus({
        preventScroll: true,
      });
    }
  });
  dialog.addEventListener('keydown', (event) => {
    if (event.altKey || event.metaKey || event.ctrlKey || !$('engineMenu').hidden) return;
    const direction = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!direction || step + direction < 0 || step + direction > 3) return;
    event.preventDefault();
    go(step + direction);
    dialog.querySelector('.current .stepbtn').focus({ preventScroll: true });
  });
  $('dismiss').innerHTML = icon('close');
  $('dismiss').onclick = finish;
  localizeStatic(dialog);
  setTheme();
  renderEngine();
  render();
  if (win.ResizeObserver) observer.observe($('box'));
  // Hide the unstyled illustration while the packaged stylesheet is being read.
  dialog.style.visibility = 'hidden';
  css.onload = () => {
    dialog.style.removeProperty('visibility');
    if (dialog.open) $('title').focus({ preventScroll: true });
    fit();
  };
  css.onerror = finish;
  doc.body.append(host);
  try {
    dialog.showModal();
  } catch (error) {
    observer?.disconnect();
    host.remove();
    throw error;
  }
  return dialog;
}
