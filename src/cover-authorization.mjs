import { t, localizeStatic } from './i18n.mjs';
// The optional permission is global, but cover jobs still process only saved
// records. This is the only place allowed to request website permissions.
export const COVER_ORIGINS = Object.freeze(['http://*/*', 'https://*/*']);
const INTRO_KEY = 'coverAuthorizationIntroSeen';

// Called by the background's serialized command queue to avoid showing the
// first-use dialog in two extension windows concurrently.
export async function claimCoverIntro(api = chrome) {
  const data = await api.storage.local.get(INTRO_KEY);
  if (data[INTRO_KEY] === true) return false;
  const granted = await api.permissions.contains({origins:[...COVER_ORIGINS]});
  await api.storage.local.set({[INTRO_KEY]:true});
  return !granted;
}

export function installCoverAuthorization(doc = document, api = chrome) {
  const dialog = doc.createElement('dialog');
  dialog.id = 'cover-authorization-dialog';
  dialog.className = 'cover-authorization-dialog';
  dialog.setAttribute('aria-labelledby', 'cover-authorization-title');
  dialog.innerHTML = `
    <div class="cover-auth-icon"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11z"/><path d="m9 12 2 2 4-4"/></svg></div>
    <h2 id="cover-authorization-title">内容访问授权</h2>
    <p class="cover-auth-description">一次授予所有 HTTP/HTTPS 网站访问权限。WebLibrary 仅读取已收藏的网页及 PDF 内容，用于生成封面。</p>
    <p class="cover-auth-status" data-cover-status role="status" aria-live="polite" hidden></p>
    <button class="primary wide" type="button" data-cover-enable disabled>允许访问</button>
    <button class="cover-auth-skip" type="button" data-cover-skip>暂不授权</button>
    <p class="cover-auth-note">仅处理主动收藏的内容，阅读记录和封面保存在本地。<br>可在浏览器扩展设置中撤销网站访问权限。</p>`;
  localizeStatic(dialog);
  doc.body.append(dialog);
  const enable = dialog.querySelector('[data-cover-enable]');
  const skip = dialog.querySelector('[data-cover-skip]');
  const status = dialog.querySelector('[data-cover-status]');
  let busy = false, generation = 0;
  function showStatus(message) {
    status.textContent = message;
    status.hidden = !message;
  }
  async function open() {
    if (dialog.open) return;
    const about = doc.querySelector('#about-dialog');
    if (about?.open) about.close();
    const id = ++generation;
    enable.hidden = false;
    enable.disabled = true;
    skip.textContent = t('暂不授权');
    showStatus('');
    dialog.showModal();
    try {
      const granted = await api.permissions.contains({origins:[...COVER_ORIGINS]});
      if (id !== generation || !dialog.open) return;
      enable.hidden = granted;
      skip.textContent = granted ? t('完成') : t('暂不授权');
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
      const granted = await api.permissions.request({origins:[...COVER_ORIGINS]});
      if (granted) dialog.close();
      else showStatus(t('未授权，仍可正常收藏。'));
    } catch (error) {
      showStatus(t('授权失败，可稍后在「关于 → 访问权限」中重试。'));
    } finally {
      busy = false;
      enable.disabled = false;
      skip.disabled = false;
    }
  });
  skip.addEventListener('click', () => { if (!busy) dialog.close(); });
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  dialog.addEventListener('close', () => { generation++; });
  doc.querySelector('[data-cover-authorization]')?.addEventListener('click', () => { open().catch(console.error); });
  async function offerOnce() {
    const result = await api.runtime.sendMessage({namespace:'weblibrary',type:'claim-cover-intro'});
    if (result?.ok && result.show) await open();
  }
  return {dialog, open, offerOnce};
}
