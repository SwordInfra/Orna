import { t, localizeStatic } from './i18n.mjs';
// The optional permission is global, but cover jobs still process only saved
// records. The shared request helper is used only from explicit user gestures.
export const COVER_ORIGINS = Object.freeze(['http://*/*', 'https://*/*']);
// Both the welcome page and manual Settings dialog use the same optional grant.
export function requestContentAccess(api = chrome) {
  return api.permissions.request({origins:COVER_ORIGINS});
}

export function installCoverAuthorization(doc = document, api = chrome) {
  const dialog = doc.createElement('dialog');
  dialog.id = 'cover-authorization-dialog';
  dialog.className = 'cover-authorization-dialog';
  dialog.setAttribute('aria-labelledby', 'cover-authorization-title');
  dialog.innerHTML = `
    <div class="cover-auth-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11z"/><path d="m9 12 2 2 4-4"/></svg></div>
    <h2 id="cover-authorization-title">内容访问授权</h2>
    <p class="cover-auth-description">授权访问所有 HTTP/HTTPS 网站，用于读取已收藏的网页及 PDF 内容。</p>
    <p class="cover-auth-status" data-cover-status role="status" aria-live="polite" hidden></p>
    <button class="primary wide" type="button" data-cover-enable disabled>允许访问</button>
    <button class="cover-auth-skip" type="button" data-cover-skip>暂不授权</button>
    <button class="primary wide" type="button" data-cover-done hidden>完成</button>
    <p class="cover-auth-note">可在浏览器扩展设置中撤销网站访问权限。</p>`;
  localizeStatic(dialog);
  doc.body.append(dialog);
  const enable = dialog.querySelector('[data-cover-enable]');
  const skip = dialog.querySelector('[data-cover-skip]');
  const done = dialog.querySelector('[data-cover-done]');
  const status = dialog.querySelector('[data-cover-status]');
  let busy = false, generation = 0;
  function showStatus(message) {
    status.textContent = message;
    status.hidden = !message;
  }
  async function open() {
    if (dialog.open) return;
    const settings = doc.querySelector('#settings-dialog');
    if (settings?.open && !settings.classList.contains('settings-page')) settings.close();
    const id = ++generation;
    enable.hidden = false;
    enable.disabled = true;
    skip.hidden = false;
    done.hidden = true;
    showStatus('');
    dialog.showModal();
    try {
      const granted = await api.permissions.contains({origins:COVER_ORIGINS});
      if (id !== generation || !dialog.open) return;
      enable.hidden = granted;
      skip.hidden = granted;
      done.hidden = !granted;
      if (granted) showStatus(t('内容访问权限已授权。'));
    } catch (error) {
      if (id === generation && dialog.open) showStatus(t('无法检查授权状态，请重试。'));
    } finally {
      if (id === generation) enable.disabled = false;
    }
  }
  enable.addEventListener('click', async () => {
    if (busy || enable.disabled) return;
    busy = true;
    enable.disabled = true;
    skip.disabled = true;
    showStatus('');
    try {
      // Request synchronously from the explicit user gesture. The browser
      // may close the toolbar popup; background onAdded resumes pending jobs.
      const granted = await requestContentAccess(api);
      if (granted) dialog.close();
      else showStatus(t('未授权，仍可正常收藏。'));
    } catch (error) {
      showStatus(t('授权失败，可稍后在「设置 → 访问权限」中重试。'));
    } finally {
      busy = false;
      enable.disabled = false;
      skip.disabled = false;
    }
  });
  skip.addEventListener('click', () => { if (!busy) dialog.close(); });
  done.addEventListener('click', () => { if (!busy) dialog.close(); });
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  dialog.addEventListener('close', () => { generation++; });
  doc.querySelector('[data-cover-authorization]')?.addEventListener('click', () => { open().catch(console.error); });
  return {dialog, open};
}
