import {createRecordStore} from './record-store.mjs';
import { contentAccessOrigins, requestContentAccess } from './cover-authorization.mjs';
import { t } from './i18n.mjs';
import { extensionSettingsUrl, hasFileSchemeAccess, supportsVisualProgress } from './browser/identity.mjs';
export { extensionSettingsUrl };

// onInstalled is distinct from startup and upgrade; existing installations
// must never be interrupted by this first-install guide.
export async function openWelcomeOnInstall(details, api = chrome) {
  if (details.reason !== 'install' && details.reason !== 'update') return false;
  const data = await createRecordStore(api.storage.local).list(['welcomeIntroduced','coverAuthorizationIntroSeen','shelves']);
  if (data.welcomeIntroduced === true) return false;
  // Unpacked Chromium may emit install again after a profile restart.
  // Existing users (including those upgrading from the previous intro) must
  // not be prompted. Persist only this independent guide marker.
  const existing = data.coverAuthorizationIntroSeen === true ||
    data.books?.some(book=>book.tracked === true) ||
    data.shelves?.some(category=>category.id !== 'reading');
  await api.storage.local.set({welcomeIntroduced:true,...(details.reason==='install'&&!existing?{welcomeAuthorizationPending:true}:{})});
  if (details.reason !== 'install' || existing) return false;
  await api.tabs.create({url:api.runtime.getURL('src/welcome.html')});
  return true;
}
export function installWelcome(doc = document, api = chrome, {navigate=()=>doc.defaultView.location.replace('library.html'),offerTrial=async()=>false,navigateTrial=()=>doc.defaultView.location.replace('trial-welcome.html')}={}) {
  const start=doc.querySelector('#welcome-start');
  const required=doc.querySelector('#welcome-required');
  let starting=false;
  const access = doc.querySelector('#welcome-access');
  const files = doc.querySelector('#welcome-files');
  const accessStatus = doc.querySelector('#welcome-access-status');
  const filesStatus = doc.querySelector('#welcome-files-status');
  const win = doc.defaultView;
  const ua=win.navigator.userAgent;
  const supported=supportsVisualProgress(ua);
  const settingsUrl=extensionSettingsUrl(api.runtime.id,ua);
  if(supported){
    doc.querySelector('#welcome-access-description').textContent=t('授权所有网站访问后，Orna 自动记录已收藏且位于前台的 PDF 页码。截图仅在内存处理，不保存或上传。');
    doc.querySelector('#welcome-files-description').textContent=t('允许 Orna 读取已收藏的本地 PDF 内容。需在浏览器扩展设置中开启「允许访问文件网址」。');
  }
  let busy = false, generation = 0;
  function status(element, message) {
    element.textContent = message;
    element.hidden = !message;
  }
  async function refresh() {
    const revision = ++generation;
    const [web, local] = await Promise.allSettled([
      api.permissions.contains({origins:contentAccessOrigins(ua)}),
      hasFileSchemeAccess(api)
    ]);
    if (revision !== generation) return false;
    const granted = web.status === 'fulfilled' && web.value;
    const allowed = local.status === 'fulfilled' && local.value;
    access.textContent = t(granted ? '已授权' : '授权');
    access.disabled = busy || granted;
    files.textContent = t(allowed ? '已授权' : '去设置');
    files.disabled = allowed;
    files.dataset.granted = String(allowed);
    if (granted) status(accessStatus,'');
    if (allowed) status(filesStatus,'');
    const complete=Boolean(granted&&allowed);
    start.disabled=!complete||busy||starting;
    required.hidden=complete;
    return complete;
  }
  access.addEventListener('click', async () => {
    if (busy || access.disabled) return;
    busy = true;
    access.disabled = true;
    status(accessStatus,'');
    try {
      // Start the browser permission request directly in the click gesture.
      if (!await requestContentAccess(api,ua)) status(accessStatus,t('未授权，请完成授权后继续。'));
    } catch {
      status(accessStatus,t('授权失败，请重试。'));
    } finally {
      busy = false;
      await refresh();
    }
  });
  files.addEventListener('click', async () => {
    if (files.disabled) return;
    try {
      await api.tabs.create({url:settingsUrl});
      status(filesStatus,t('开启后返回此页，完成所有授权。'));
    } catch {
      status(filesStatus,t('请在浏览器扩展详情中开启「允许访问文件网址」。'));
    }
  });
  start.addEventListener('click',async()=>{
    if(start.disabled||starting)return;
    starting=true;start.disabled=true;
    try{
      if(!await refresh())return;
      const pending=(await api.storage.local.get('welcomeAuthorizationPending')).welcomeAuthorizationPending===true;
      await api.storage.local.set({welcomeAuthorizationPending:false});
      if(pending&&await Promise.resolve().then(offerTrial).catch(()=>false))navigateTrial();else navigate();
    }finally{starting=false;await refresh();}
  });
  win.addEventListener('focus',()=>refresh());
  doc.addEventListener('visibilitychange',()=>{if (!doc.hidden) refresh();});
  api.permissions.onAdded?.addListener(refresh);
  api.permissions.onRemoved?.addListener(refresh);
  return {refresh};
}
