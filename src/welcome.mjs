import { COVER_ORIGINS, requestContentAccess } from './cover-authorization.mjs';
import { t } from './i18n.mjs';

// onInstalled is distinct from startup and upgrade; existing installations
// must never be interrupted by this first-install guide.
export async function openWelcomeOnInstall(details, api = chrome) {
  if (details.reason !== 'install' && details.reason !== 'update') return false;
  const data = await api.storage.local.get(['welcomeIntroduced','coverAuthorizationIntroSeen','books','shelves']);
  if (data.welcomeIntroduced === true) return false;
  // Unpacked Chromium may emit install again after a profile restart.
  // Existing users (including those upgrading from the previous intro) must
  // not be prompted. Persist only this independent guide marker.
  const existing = data.coverAuthorizationIntroSeen === true ||
    data.books?.some(book=>book.tracked === true) ||
    data.shelves?.some(category=>category.id !== 'reading');
  await api.storage.local.set({welcomeIntroduced:true});
  if (details.reason !== 'install' || existing) return false;
  await api.tabs.create({url:api.runtime.getURL('src/welcome.html')});
  return true;
}
export function extensionSettingsUrl(id, userAgent = '') {
  const scheme = /\bEdg\//.test(userAgent) ? 'edge' : 'chrome';
  return scheme+'://extensions/?id='+encodeURIComponent(id);
}
export function installWelcome(doc = document, api = chrome) {
  const access = doc.querySelector('#welcome-access');
  const files = doc.querySelector('#welcome-files');
  const accessStatus = doc.querySelector('#welcome-access-status');
  const filesStatus = doc.querySelector('#welcome-files-status');
  const win = doc.defaultView;
  let busy = false, generation = 0;
  function status(element, message) {
    element.textContent = message;
    element.hidden = !message;
  }
  async function refresh() {
    const revision = ++generation;
    const [web, local] = await Promise.allSettled([
      api.permissions.contains({origins:[...COVER_ORIGINS]}),
      api.extension.isAllowedFileSchemeAccess()
    ]);
    if (revision !== generation) return;
    const granted = web.status === 'fulfilled' && web.value;
    const allowed = local.status === 'fulfilled' && local.value;
    access.textContent = t(granted ? '已授权' : '授权');
    access.disabled = busy || granted;
    files.textContent = t(allowed ? '已授权' : '去设置');
    files.disabled = allowed;
    files.dataset.granted = String(allowed);
    if (granted) status(accessStatus,'');
    if (allowed) status(filesStatus,'');
  }
  access.addEventListener('click', async () => {
    if (busy || access.disabled) return;
    busy = true;
    access.disabled = true;
    status(accessStatus,'');
    try {
      // Start the browser permission request directly in the click gesture.
      if (!await requestContentAccess(api)) status(accessStatus,t('未授权，仍可正常收藏。'));
    } catch {
      status(accessStatus,t('授权失败，可稍后在「关于 → 访问权限」中重试。'));
    } finally {
      busy = false;
      await refresh();
    }
  });
  files.addEventListener('click', async () => {
    if (files.disabled) return;
    try {
      await api.tabs.create({url:extensionSettingsUrl(api.runtime.id,win.navigator.userAgent)});
      status(filesStatus,t('开启后返回此页；若页面关闭，请从工具栏继续使用。'));
    } catch {
      status(filesStatus,t('请在浏览器扩展详情中开启「允许访问文件网址」。'));
    }
  });
  win.addEventListener('focus',()=>refresh());
  doc.addEventListener('visibilitychange',()=>{if (!doc.hidden) refresh();});
  api.permissions.onAdded?.addListener(refresh);
  api.permissions.onRemoved?.addListener(refresh);
  return {refresh};
}
