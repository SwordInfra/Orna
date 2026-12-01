// Browser identity is only needed for private browser capabilities and URLs.
export function browserKind(userAgent=globalThis.navigator?.userAgent||''){
  return /\bEdg\//.test(userAgent)?'edge':'chrome';
}
export function extensionSettingsUrl(id,userAgent=globalThis.navigator?.userAgent||''){
  return browserKind(userAgent)+'://extensions/?id='+encodeURIComponent(id);
}

// Declaring this optional permission does not grant access to any tab.
export function supportsVisualProgress(userAgent=globalThis.navigator?.userAgent||''){
  return browserKind(userAgent)==='chrome'&&/\bChrome\//.test(userAgent);
}
export const hasVisualPermission=api=>api.permissions.contains({permissions:['activeTab']});
export const requestVisualPermission=api=>api.permissions.request({permissions:['activeTab']});
