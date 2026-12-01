// Browser identity is only needed for private browser capabilities and URLs.
export function browserKind(userAgent=globalThis.navigator?.userAgent||''){
  if (/\bEdg\//.test(userAgent)) return 'edge';
  if (/\bMacintosh\b/.test(userAgent) && /\bVersion\/[\d.]+.*\bSafari\//.test(userAgent) && !/\b(?:Chrome|Chromium|CriOS|EdgiOS|OPR|FxiOS)\//.test(userAgent)) return 'safari';
  return 'chrome';
}
export function extensionSettingsUrl(id,userAgent=globalThis.navigator?.userAgent||''){
  const kind=browserKind(userAgent);
  return kind==='safari'?null:kind+'://extensions/?id='+encodeURIComponent(id);
}

// Declaring this optional permission does not grant access to any tab.
export function supportsVisualProgress(userAgent=globalThis.navigator?.userAgent||''){
  return browserKind(userAgent)==='chrome'&&/\bChrome\//.test(userAgent);
}
export const hasVisualPermission=api=>api.permissions.contains({permissions:['activeTab']});
export const requestVisualPermission=api=>api.permissions.request({permissions:['activeTab']});

// Safari does not expose Chromium's file-access toggle. Never assume access.
export const hasFileSchemeAccess=async api=>Boolean(await api.extension?.isAllowedFileSchemeAccess?.());
