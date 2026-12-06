import {isCrxDistribution,createCrxUpdateSection} from './crx-update-ui.mjs';
import { extensionSettingsUrl } from './browser/identity.mjs';
import { contentAccessOrigins } from './cover-authorization.mjs';
import { CLOUD_STATUS_KEY } from './cloud-status.mjs';
import { ACCOUNT_KEY } from './account-client.mjs';
import { createOptionPicker } from './categories.mjs';
import { t, localizeStatic, getLanguagePreference, getLocale } from './i18n.mjs';
// Shared About dialog. The installed manifest is the sole UI version source.
export function installAbout(doc = document, manifest = chrome.runtime.getManifest()) {
  const entry = doc.querySelector('#settings-dialog #open-about');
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
      <p>你的私人阅读空间</p>
    </div>
    <nav class="about-links" aria-label="关于 Orna">
      <a data-about-document href="welcome.html" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h7a2 2 0 0 1 2 2v14a3 3 0 0 0-3-3H4zM13 6a2 2 0 0 1 2-2h5v13h-4a3 3 0 0 0-3 3"/></svg><span>使用引导</span><b aria-hidden="true">›</b></a>
      <a data-about-contact href="mailto:dj@swordlab.dev"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg><span>联系开发者<small>dj@swordlab.dev</small></span><b aria-hidden="true">›</b></a>
      <a data-about-feedback href="mailto:dj@swordlab.dev?subject=Orna%20Feedback"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 4H4a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h3l4 3v-3h9a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2z"/></svg><span>问题反馈</span><b aria-hidden="true">›</b></a>
      <a data-about-document href="privacy.html" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11z"/><path d="m9 12 2 2 4-4"/></svg><span>隐私政策</span><b aria-hidden="true">›</b></a>
      <a data-about-document href="licenses.html" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 2h8l4 4v16H6zM14 2v5h4"/><path d="m10 12-2 2 2 2m4-4 2 2-2 2"/></svg><span>第三方许可</span><b aria-hidden="true">›</b></a>
      <a data-about-document href="changelog.html" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-7M3 3v6h6M12 7v5l3 2"/></svg><span>版本更新记录</span><b aria-hidden="true">›</b></a>
    </nav>
    <p class="about-copyright">© 2026 SwordLab</p>`;
  if(isCrxDistribution(manifest)){
    const version=doc.createElement('p');
    version.className='crx-about-version';
    version.textContent=manifest.version;
    dialog.querySelector('.about-brand').append(version);
  }else{
    const version=doc.createElement('section');
    version.className='about-version-card';
    version.innerHTML='<div class="update-heading"><strong></strong></div><div class="update-versions"><div class="update-version"><span data-current-label></span><strong data-current-version></strong></div><span class="update-status"></span></div>';
    version.querySelector('.update-heading strong').textContent=t('软件更新');
    version.querySelector('[data-current-label]').textContent=t('当前版本');
    version.querySelector('[data-current-version]').textContent=manifest.version||'—';
    version.querySelector('.update-status').textContent=t('更新由安装渠道管理');
    dialog.querySelector('.about-brand').after(version);
  }
  localizeStatic(dialog);
  doc.body.append(dialog);
  bindDialog(entry, dialog);
  return dialog;
}

// Shared Settings dialog for the toolbar popup and full library page.
export function installSettings(doc = document, language, send = message => chrome.runtime.sendMessage(message), {inline = false, theme, storageEvents=(doc.defaultView?.chrome||globalThis.chrome)?.storage?.onChanged, manifest = doc.defaultView?.chrome?.runtime?.getManifest?.()} = {}) {
  const existing = doc.querySelector('#settings-dialog');
  if (existing) return existing;
  const entry = doc.querySelector('#open-settings');
  if (!entry) return null;
  const dialog = doc.createElement('dialog');
  dialog.id = 'settings-dialog';
  dialog.className = inline ? 'settings-dialog settings-page' : 'about-dialog settings-dialog';
  dialog.setAttribute('aria-labelledby', 'settings-title');
  dialog.innerHTML = `
    <button class="about-close" type="button" aria-label="关闭设置">×</button>
    <h2 id="settings-title">设置</h2>
    <section id="settings-general" class="settings-card settings-general" aria-labelledby="settings-general-title">
    <h3 id="settings-general-title">常规</h3>
    <dl class="about-details">
      <div class="about-language-row"><dt id="ui-language-label">界面语言</dt><dd><div id="ui-language"></div></dd></div>
      <div class="about-theme-row"><dt id="ui-theme-label">外观</dt><dd><div id="ui-theme"></div></dd></div>
    </dl>
    <p id="theme-error" class="language-error" role="alert" hidden></p>
    <p id="language-error" class="language-error" role="alert" hidden></p>
    <div class="settings-permission-rows">
      <div class="settings-item settings-permission-row settings-local-file" hidden>
        <div><strong id="settings-file-title">本地 PDF 访问权限</strong><p>允许读取电脑中已收藏的 PDF 文件内容</p></div>
        <div class="settings-row-actions"><span id="settings-file-status" class="permission-state" role="status">正在获取…</span><button id="settings-file-access" class="outline" type="button" aria-describedby="settings-file-title">去设置</button></div>
      </div>
      <div class="settings-item settings-permission-row">
        <div><strong id="settings-web-title">网站内容访问</strong><p>管理网站内容访问</p></div>
        <div class="settings-row-actions"><span id="settings-web-status" class="permission-state" role="status">正在获取…</span><button class="outline" data-cover-authorization type="button" aria-describedby="settings-web-title">去设置</button></div>
      </div>
    </div>
    </section>
    <section id="settings-cloud" class="settings-card settings-cloud" aria-labelledby="settings-cloud-title">
      <div class="settings-cloud-heading"><h3 id="settings-cloud-title">Cloud Sync</h3><a id="settings-cloud-manage" href="https://swordlab.dev/console/orna/" target="_blank" rel="noopener noreferrer" aria-describedby="settings-cloud-console-note">前往 Console ↗</a></div>
      <p id="settings-cloud-console-note" class="settings-cloud-console-note">同步模式、PDF 云端存储等配置统一在 Console 中管理。</p>
      <div class="settings-cloud-row"><strong>同步模式</strong><strong id="settings-cloud-mode" role="status" aria-live="polite">正在获取…</strong></div>
      <div class="settings-cloud-row settings-cloud-sync-row">
        <div class="settings-cloud-detail"><strong>同步状态</strong><p id="settings-cloud-last" class="settings-cloud-note" hidden></p></div>
        <div class="settings-row-actions settings-cloud-controls">
          <strong id="settings-cloud-status" role="status" aria-live="polite">正在获取…</strong>
          <div class="settings-cloud-actions">
            <button id="settings-cloud-attach" class="outline" type="button" hidden>关联此设备的阅读记录和进度</button>
            <button id="settings-cloud-consent" class="outline" type="button" hidden>同意并同步记录</button>
            <button id="settings-cloud-sync" class="outline" type="button" hidden>立即同步</button>
            <button id="settings-cloud-retry" class="outline" type="button" hidden>重试</button>
          </div>
        </div>
      </div>
      <p id="settings-cloud-note" class="settings-cloud-note" aria-live="polite" hidden></p><a id="settings-cloud-quota-manage" class="outline quota-manage" href="https://swordlab.dev/console/orna/subscription/" target="_blank" rel="noopener noreferrer" hidden>管理订阅</a>
    </section>
    ${inline ? '' : '<section class="settings-card settings-backup-link"><h3>备份与恢复</h3><a class="about-link-button" href="library.html#settings" target="_blank" rel="noopener">管理备份 ↗</a></section>'}
    <section id="settings-about" class="settings-card" aria-labelledby="open-about"><div class="about-links"><button id="open-about" class="about-link-button" type="button" aria-haspopup="dialog"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/></svg><span>关于</span><b aria-hidden="true">›</b></button></div></section>
`;
  if(isCrxDistribution(manifest)){
    dialog.querySelector('#settings-about').before(createCrxUpdateSection(doc,manifest,inline));
  }
  if (inline) {
    const general=dialog.querySelector('#settings-general');
    const appearance=doc.createElement('section');
    appearance.id='settings-appearance';
    appearance.className='settings-card';
    appearance.setAttribute('aria-labelledby','settings-appearance-title');
    appearance.innerHTML='<h3 id="settings-appearance-title">外观</h3><dl class="about-details"></dl>';
    appearance.querySelector('dl').append(dialog.querySelector('.about-theme-row'));
    appearance.append(dialog.querySelector('#theme-error'));
    const permissions=doc.createElement('section');
    permissions.id='settings-permissions';
    permissions.className='settings-card';
    permissions.setAttribute('aria-labelledby','settings-permissions-title');
    permissions.innerHTML='<h3 id="settings-permissions-title">访问权限</h3>';
    permissions.append(general.querySelector('.settings-permission-rows'));
    general.after(appearance,permissions);
    const backup=doc.querySelector('#settings-backup');
    if (backup) (dialog.querySelector('#settings-update')||dialog.querySelector('#settings-about')).before(backup);
    for (const item of doc.querySelectorAll('#settings-nav [data-settings-section]')) {
      const section=dialog.querySelector('#'+item.getAttribute('aria-controls'));
      const heading=section?.querySelector('h3');
      if (heading) heading.prepend(item.querySelector('svg').cloneNode(true));
    }
  }
  localizeStatic(dialog);
  (inline ? doc.querySelector('#settings-mount') : doc.body).append(dialog);
  if (inline) dialog.querySelector('.about-close').hidden = true;
  const mount = dialog.querySelector('#ui-language');
  const error = dialog.querySelector('#language-error');
  const picker = createOptionPicker(mount, {
    initialValue:getLanguagePreference(),
    displayName:option=>option?.id==='auto'?({en:'English','zh-CN':'简体中文','zh-TW':'繁體中文',ja:'日本語'}[getLocale()]):option?.name,
    options:[{id:'auto',name:t('跟随浏览器')},{id:'en',name:'English'},{id:'zh-CN',name:'简体中文'},{id:'zh-TW',name:'繁體中文'},{id:'ja',name:'日本語'}],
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
  const themeError = dialog.querySelector('#theme-error');
  const themeMount = dialog.querySelector('#ui-theme');
  const themePicker = createOptionPicker(themeMount, {
    initialValue:theme?.preference ?? 'system',
    options:[{id:'system',name:t('跟随系统')},{id:'light',name:t('浅色')},{id:'dark',name:t('深色')}],
    async onSelect(value) {
      themeError.hidden = true;
      if (!theme || value === theme.preference) return;
      themePicker.setDisabled(true);
      try { await theme.select(value); }
      catch {
        themePicker.select(theme.preference);
        themeError.textContent=t('切换外观失败，请重试。');
        themeError.hidden=false;
      } finally { themePicker.setDisabled(false); }
    }
  });
  themeMount.querySelector('.category-trigger').setAttribute('aria-labelledby','ui-theme-label');
  if (!theme) themePicker.setDisabled(true);
  theme?.subscribe(value=>themePicker.select(value));
  dialog.addEventListener('close',()=>{themePicker.close();themeError.hidden=true;});
  doc.addEventListener('ui-language-preference-change', event => picker.select(event.detail));
  dialog.addEventListener('close', () => { picker.close(); error.hidden = true; });
  if (inline) entry.addEventListener('click', () => { if (!dialog.open) dialog.show(); });
  else bindDialog(entry, dialog);
  const fileAccess = dialog.querySelector('#settings-file-access');
  const fileStatus = dialog.querySelector('#settings-file-status');
  const webStatus = dialog.querySelector('#settings-web-status');
  const api = doc.defaultView?.chrome || globalThis.chrome;
  const ua = doc.defaultView.navigator.userAgent;
  const settingsUrl=api?.runtime?.id&&extensionSettingsUrl(api.runtime.id,ua);
  const supportsFileAccess=Boolean(settingsUrl&&api?.extension?.isAllowedFileSchemeAccess);
  let permissionGeneration=0;
  function showPermission(status,allowed) {
    status.dataset.granted=String(allowed===true);
    status.textContent=allowed===true?'✓ '+t('已授权'):t(allowed===false?'未授权':'暂不可用');
  }
  async function refreshPermissions() {
    const generation=++permissionGeneration;
    const check=async(status,read)=>{
      let allowed;
      try { allowed=await read(); } catch {}
      if(generation===permissionGeneration)showPermission(status,allowed);
    };
    await Promise.all([
      supportsFileAccess?check(fileStatus,()=>api.extension.isAllowedFileSchemeAccess()):undefined,
      check(webStatus,()=>api?.permissions?.contains({origins:contentAccessOrigins(ua)}))
    ]);
  }
  if(supportsFileAccess) {
    fileAccess.closest('.settings-local-file').hidden=false;
    fileAccess.addEventListener('click',async()=>{
      await api.tabs.create({url:settingsUrl}).catch(console.error);
    });
  }
  entry.addEventListener('click',refreshPermissions);
  doc.defaultView?.addEventListener('focus',refreshPermissions);
  api?.permissions?.onAdded?.addListener(refreshPermissions);
  api?.permissions?.onRemoved?.addListener(refreshPermissions);
  void refreshPermissions();
  const cloudMode = dialog.querySelector('#settings-cloud-mode');
  const cloudState = dialog.querySelector('#settings-cloud-status');
  const cloudLast = dialog.querySelector('#settings-cloud-last');
  const cloudNote = dialog.querySelector('#settings-cloud-note');
  const quotaManage = dialog.querySelector('#settings-cloud-quota-manage');
  const cloudAttach = dialog.querySelector('#settings-cloud-attach');
  const cloudConsent = dialog.querySelector('#settings-cloud-consent');
  const cloudSync = dialog.querySelector('#settings-cloud-sync');
  const cloudRetry = dialog.querySelector('#settings-cloud-retry');
  const labels = {off:'已关闭同步',orna_cloud:'Orna Cloud',google_drive:'Google Drive',evernote:'Evernote'};
  const states = {never:'尚未同步',success:'最近批次已同步',syncing:'正在同步…',offline:'离线',error:'同步失败'};
  let requestId = 0, busy = false, mutating = false, snapshotPending = false;
  function setState(key,label) {
    cloudState.dataset.state=key;
    cloudState.textContent=t(label);
  }
  function resetCloudView() {
    cloudMode.textContent=t('正在获取…');
    setState('idle','正在获取…');
    cloudConsent.hidden=cloudAttach.hidden=cloudSync.hidden=cloudRetry.hidden=cloudLast.hidden=cloudNote.hidden=quotaManage.hidden=true;
    cloudLast.textContent=cloudNote.textContent='';
  }
  function render(result) {
    const {state,mode,lastSyncAt}=result;
    const syncState=result.syncState||(state==='enabled'?(lastSyncAt?'success':'never'):'idle');
    cloudMode.textContent=t(state==='signed-out'?'尚未登录':Object.hasOwn(labels,mode)?labels[mode]:state==='unavailable'?'暂不可用':'未知模式');
    const label=Object.hasOwn(states,syncState)?states[syncState]:
      ({disabled:'同步未开启','signed-out':'尚未登录',unsupported:'暂不支持','account-changed':'需要关联设备','mode-changed':'模式已变更',unavailable:'暂不可用'})[state]||'暂不可用';
    setState(syncState,label);
    const error=syncState==='offline'||syncState==='error';
    const quota=result.reason==='record_quota_exceeded';quotaManage.hidden=!quota;
    const note=quota?'云同步记录数量已达上限。新记录仍保存在本地，请释放云端名额后重试。':syncState==='offline'?'请检查网络连接后重试。':syncState==='error'?'云端同步暂不可用，请重试。':
      state==='unsupported'?'当前同步模式暂不受此版本支持。':
      state==='account-changed'&&mode==='orna_cloud'?'账号已切换，请确认是否将本机阅读记录和进度同步到当前账号。':
      state==='mode-changed'?'同步模式已变更，请刷新设置。':result.consentRequired?'完整记录同步会在 SwordLab 保存已收藏链接、标题、类别和阅读状态（非端到端加密）；不上传 PDF 正文、本地路径或封面。':'';
    cloudNote.textContent=note?t(note):'';
    cloudNote.hidden=!note;
    cloudNote.dataset.state=error?'error':'';
    cloudLast.hidden=!(Number.isFinite(lastSyncAt)&&lastSyncAt>0);
    cloudLast.textContent=cloudLast.hidden?'':t('最近成功同步：{0}',new Date(lastSyncAt).toLocaleString(getLocale()));
    cloudAttach.hidden=!(state==='account-changed'&&mode==='orna_cloud');
    cloudConsent.hidden=!(state==='enabled'&&result.consentRequired);
    cloudSync.hidden=state!=='enabled';
    cloudRetry.hidden=!(state==='unavailable'||state==='mode-changed'||(error&&state!=='enabled'&&cloudAttach.hidden));
    cloudConsent.disabled=cloudAttach.disabled=cloudSync.disabled=cloudRetry.disabled=syncState==='syncing';
  }
  async function refreshCloudMode(type='status') {
    if(!dialog.open)return;
    if(type==='snapshot'&&(mutating||busy)){snapshotPending=true;return;}
    if(mutating)return;
    const isAction=type==='sync'||type==='attach'||type==='consent';
    if(isAction)mutating=true;
    busy=true;
    const id=++requestId;
    if(isAction){
      setState('syncing','正在同步…');
      cloudConsent.disabled=cloudAttach.disabled=cloudSync.disabled=cloudRetry.disabled=true;
    }
    try{
      const result=await send({namespace:'orna-cloud',type});
      if(!dialog.open||id!==requestId)return;
      if(!result?.ok)throw Error('Cloud settings unavailable');
      render(result);
    }catch{
      if(dialog.open&&id===requestId)render({state:'unavailable',syncState:'error'});
    }finally{
      if(isAction)mutating=false;
      if(id===requestId){
        busy=false;
        if(snapshotPending&&dialog.open){snapshotPending=false;void refreshCloudMode('snapshot');}
      }else if(isAction&&dialog.open)void refreshCloudMode();
    }
  }
  cloudAttach.addEventListener('click',()=>refreshCloudMode('attach'));
  cloudConsent.addEventListener('click',()=>refreshCloudMode('consent'));
  cloudSync.addEventListener('click',()=>refreshCloudMode('sync'));
  cloudRetry.addEventListener('click',()=>refreshCloudMode());
  entry.addEventListener('click',()=>refreshCloudMode());
  doc.defaultView?.addEventListener('focus',()=>refreshCloudMode());
  // Background progress updates are local diagnostics; snapshot requests
  // never initiate another network sync or settings fetch.
  storageEvents?.addListener((changes,area)=>{
    if(area!=='local'||!dialog.open)return;
    if(changes[ACCOUNT_KEY]){
      // Remove the previous credential's mode and timestamps immediately.
      ++requestId;busy=false;snapshotPending=false;resetCloudView();
      void refreshCloudMode();
    }else if(changes[CLOUD_STATUS_KEY])void refreshCloudMode('snapshot');
  });
  dialog.addEventListener('close',()=>{++requestId;busy=false;snapshotPending=false;resetCloudView();});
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
