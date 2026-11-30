import { createOptionPicker } from './categories.mjs';
import { t, localizeStatic, getLanguagePreference } from './i18n.mjs';
// Shared About dialog. The installed manifest is the sole UI version source.
export function installAbout(doc = document, manifest = chrome.runtime.getManifest()) {
  const entry = doc.querySelector('#open-about');
  const existing = doc.querySelector('#about-dialog');
  if (existing) return existing;
  if (!entry) return null;
  const dialog = doc.createElement('dialog');
  dialog.id = 'about-dialog';
  dialog.className = 'about-dialog';
  dialog.setAttribute('aria-labelledby', 'about-title');
  // This is static bundled markup. Version strings are set as text below.
  dialog.innerHTML = `
    <button class="about-close" type="button" aria-label="关闭关于">×</button>
    <div class="about-brand">
      <img src="assets/icon-128.png" width="64" height="64" alt="">
      <h2 id="about-title">Orna</h2>
      <span class="about-version"></span>
      <p>你的私人阅读空间</p>
    </div>
    <dl class="about-details">
      <div><dt>开发者</dt><dd>SwordLab</dd></div>
      <div><dt>数据存储</dt><dd>本地存储 · 可选进度同步</dd></div>
    </dl>
    <nav class="about-links" aria-label="关于 Orna">
      <a data-about-document href="welcome.html" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h7a2 2 0 0 1 2 2v14a3 3 0 0 0-3-3H4zM13 6a2 2 0 0 1 2-2h5v13h-4a3 3 0 0 0-3 3"/></svg><span>使用引导</span><b aria-hidden="true">›</b></a>
      <a data-about-contact href="mailto:dj@swordlab.dev"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg><span>联系开发者<small>dj@swordlab.dev</small></span><b aria-hidden="true">›</b></a>
      <a data-about-feedback href="mailto:dj@swordlab.dev?subject=Orna%20Feedback"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 4H4a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h3l4 3v-3h9a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z"/></svg><span>问题反馈</span><b aria-hidden="true">›</b></a>
      <a data-about-document href="privacy.html" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11z"/><path d="m9 12 2 2 4-4"/></svg><span>隐私政策</span><b aria-hidden="true">›</b></a>
      <a data-about-document href="licenses.html" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 2h8l4 4v16H6zM14 2v5h4"/><path d="m10 12-2 2 2 2m4-4 2 2-2 2"/></svg><span>第三方许可</span><b aria-hidden="true">›</b></a>
      <a data-about-document href="changelog.html" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-7M3 3v6h6M12 7v5l3 2"/></svg><span>版本更新记录</span><b aria-hidden="true">›</b></a>
    </nav>
    <p class="about-copyright">© 2026 SwordLab</p>`;
  dialog.querySelector('.about-version').textContent = 'VERSION ' + manifest.version;
  localizeStatic(dialog);
  doc.body.append(dialog);
  bindDialog(entry, dialog);
  return dialog;
}

// Shared Settings dialog for the toolbar popup and full library page.
export function installSettings(doc = document, language, send = message => chrome.runtime.sendMessage(message)) {
  const existing = doc.querySelector('#settings-dialog');
  if (existing) return existing;
  const entry = doc.querySelector('#open-settings');
  if (!entry) return null;
  const dialog = doc.createElement('dialog');
  dialog.id = 'settings-dialog';
  dialog.className = 'about-dialog settings-dialog';
  dialog.setAttribute('aria-labelledby', 'settings-title');
  dialog.innerHTML = `
    <button class="about-close" type="button" aria-label="关闭设置">×</button>
    <h2 id="settings-title">设置</h2>
    <dl class="about-details">
      <div class="about-language-row"><dt id="ui-language-label">界面语言</dt><dd><div id="ui-language"></div></dd></div>
    </dl>
    <p id="language-error" class="language-error" role="alert" hidden></p>
    <section class="settings-cloud" aria-labelledby="settings-cloud-title">
      <div class="settings-cloud-heading"><h3 id="settings-cloud-title">Cloud Sync</h3><a id="settings-cloud-manage" href="https://swordlab.dev/console/orna/" target="_blank" rel="noopener noreferrer">管理同步模式 ↗</a></div>
      <div class="settings-cloud-row"><span>同步模式</span><strong id="settings-cloud-mode" role="status" aria-live="polite">正在获取…</strong></div>
      <p id="settings-cloud-note" class="settings-cloud-note" hidden></p>
      <div class="settings-cloud-actions">
        <button id="settings-cloud-attach" class="outline" type="button" hidden>关联此设备的阅读进度</button>
        <button id="settings-cloud-sync" class="outline" type="button" hidden>立即同步</button>
      </div>
    </section>
    <div class="about-links">
      <button class="about-link-button" data-cover-authorization type="button"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11z"/><path d="m9 12 2 2 4-4"/></svg><span>访问权限<small>管理网站内容访问</small></span><b aria-hidden="true">›</b></button>
    </div>`;
  localizeStatic(dialog);
  doc.body.append(dialog);
  const mount = dialog.querySelector('#ui-language');
  const error = dialog.querySelector('#language-error');
  const picker = createOptionPicker(mount, {
    initialValue:getLanguagePreference(),
    options:[{id:'auto',name:t('跟随浏览器')},{id:'zh-CN',name:'简体中文'},{id:'en',name:'English'}],
    async onSelect(value) {
      error.hidden = true;
      if (!language || value === getLanguagePreference()) return;
      picker.setDisabled(true);
      try { await language.select(value); }
      catch {
        picker.select(getLanguagePreference());
        error.textContent = t('切换语言失败，请重试。');
        error.hidden = false;
      } finally { picker.setDisabled(false); }
    }
  });
  mount.querySelector('.category-trigger').setAttribute('aria-labelledby','ui-language-label');
  if (!language) picker.setDisabled(true);
  doc.addEventListener('ui-language-preference-change', event => picker.select(event.detail));
  dialog.addEventListener('close', () => { picker.close(); error.hidden = true; });
  bindDialog(entry, dialog);
  const cloudMode = dialog.querySelector('#settings-cloud-mode');
  const cloudNote = dialog.querySelector('#settings-cloud-note');
  const cloudAttach = dialog.querySelector('#settings-cloud-attach');
  const cloudSync = dialog.querySelector('#settings-cloud-sync');
  const labels = {off:'已关闭同步',orna_cloud:'Orna Cloud',google_drive:'Google Drive',evernote:'Evernote'};
  let requestId = 0;
  let mutating = false;
  async function refreshCloudMode(type = 'status') {
    if (!dialog.open || mutating) return;
    const isAction = type !== 'status';
    if(isAction)mutating=true;
    const id = ++requestId;
    cloudMode.textContent = t('正在获取…');
    cloudNote.hidden = true;
    cloudAttach.hidden = cloudSync.hidden = true;
    try {
      const result = await send({namespace:'orna-cloud',type});
      if (!dialog.open || id !== requestId) return;
      if (!result?.ok) throw new Error('Cloud settings unavailable');
      if (result.state === 'signed-out') {
        cloudMode.textContent = t('尚未登录');
        return;
      }
      if (!['enabled','disabled','unsupported','account-changed','mode-changed'].includes(result.state)) throw new Error('Cloud settings unavailable');
      cloudMode.textContent = t(Object.hasOwn(labels,result.mode) ? labels[result.mode] : '未知模式');
      cloudAttach.hidden = !(result.state === 'account-changed' && result.mode === 'orna_cloud');
      cloudSync.hidden = result.state !== 'enabled';
      const note = result.state === 'unsupported' ? '当前同步模式暂不受此版本支持。' :
        result.state === 'account-changed' && result.mode === 'orna_cloud' ? '账号已切换，请确认是否关联本机阅读进度。' :
        result.state === 'mode-changed' ? '同步模式已变更，请刷新设置。' : '';
      if (note || (result.state === 'enabled' && result.lastSyncAt)) {
        cloudNote.textContent = note ? t(note) : t('最近同步：{0}', new Date(result.lastSyncAt).toLocaleString());
        cloudNote.hidden = false;
      }
    } catch {
      if (!dialog.open || id !== requestId) return;
      cloudMode.textContent = t('暂不可用');
    } finally {
      if(isAction){mutating=false;if(dialog.open && id!==requestId)void refreshCloudMode();}
    }
  }
  cloudAttach.addEventListener('click',()=>refreshCloudMode('attach'));
  cloudSync.addEventListener('click',()=>refreshCloudMode('sync'));
  entry.addEventListener('click', () => refreshCloudMode());
  doc.defaultView?.addEventListener('focus', () => refreshCloudMode());
  dialog.addEventListener('close', () => { ++requestId; });
  return dialog;
}

function bindDialog(entry, dialog) {
  entry.addEventListener('click', () => { if (!dialog.open) dialog.showModal(); });
  dialog.querySelector('.about-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right ||
        event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
  });
}
