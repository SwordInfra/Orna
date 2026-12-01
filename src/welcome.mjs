import {createRecordStore} from './record-store.mjs';
import { COVER_ORIGINS, requestContentAccess } from './cover-authorization.mjs';
import { t } from './i18n.mjs';
import { extensionSettingsUrl, hasFileSchemeAccess, supportsVisualProgress, hasVisualPermission, requestVisualPermission } from './browser/identity.mjs';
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
export function installWelcome(doc = document, api = chrome, {navigate=()=>doc.defaultView.location.replace('library.html')}={}) {
  const start=doc.querySelector('#welcome-start');
  const required=doc.querySelector('#welcome-required');
  let starting=false;
  const access = doc.querySelector('#welcome-access');
  const files = doc.querySelector('#welcome-files');
  const accessStatus = doc.querySelector('#welcome-access-status');
  const filesStatus = doc.querySelector('#welcome-files-status');
  const win = doc.defaultView;
  const visual=doc.querySelector('#welcome-visual');
  const visualStatus=doc.querySelector('#welcome-visual-status');
  const supported=supportsVisualProgress(win.navigator.userAgent);
  const settingsUrl=extensionSettingsUrl(api.runtime.id,win.navigator.userAgent);
  const fileToggle=Boolean(settingsUrl);
  files.closest('.welcome-row').hidden=!fileToggle;
  doc.querySelector('#welcome-visual-row').hidden=!supported;
  if(supported)doc.querySelector('#welcome-files-description').textContent=t('允许 Orna 读取已收藏的本地 PDF 内容。需在浏览器扩展设置中开启「允许访问文件网址」。');
  let busy = false, visualBusy=false, generation = 0;
  function status(element, message) {
    element.textContent = message;
    element.hidden = !message;
  }
  async function refresh() {
    const revision = ++generation;
    const [web, local, visualGrant] = await Promise.allSettled([
      api.permissions.contains({origins:[...COVER_ORIGINS]}),
      hasFileSchemeAccess(api),
      supported?hasVisualPermission(api):false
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
    const visualAllowed=visualGrant.status==='fulfilled'&&visualGrant.value;
    visual.textContent=t(visualAllowed?'已授权':'授权');
    visual.disabled=!supported||visualBusy||visualAllowed;
    if(visualAllowed)status(visualStatus,'');
    const complete=Boolean(granted&&(!fileToggle||allowed)&&(!supported||visualAllowed));
    start.disabled=!complete||busy||visualBusy||starting;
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
      if (!await requestContentAccess(api)) status(accessStatus,t('未授权，请完成授权后继续。'));
    } catch {
      status(accessStatus,t('授权失败，请重试。'));
    } finally {
      busy = false;
      await refresh();
    }
  });
  visual.addEventListener('click',async()=>{
    if(!supported||visualBusy||visual.disabled)return;
    visualBusy=true;visual.disabled=true;
    try{
      if(!await requestVisualPermission(api))status(visualStatus,t('未授权，请完成授权后继续。'));
    }catch{status(visualStatus,t('授权失败，请重试。'));}
    finally{visualBusy=false;await refresh();}
  });
  files.addEventListener('click', async () => {
    if (files.disabled||!settingsUrl) return;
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
      await api.storage.local.set({welcomeAuthorizationPending:false});
      navigate();
    }finally{starting=false;await refresh();}
  });
  win.addEventListener('focus',()=>refresh());
  doc.addEventListener('visibilitychange',()=>{if (!doc.hidden) refresh();});
  api.permissions.onAdded?.addListener(refresh);
  api.permissions.onRemoved?.addListener(refresh);
  return {refresh};
}
