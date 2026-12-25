// Browser identity is only needed for private browser capabilities and URLs.
export function browserKind(userAgent=globalThis.navigator?.userAgent||''){
  if (/\bEdg\//.test(userAgent)) return 'edge';
  return 'chrome';
}
export function extensionSettingsUrl(id,userAgent=globalThis.navigator?.userAgent||''){
  const kind=browserKind(userAgent);
  return kind+'://extensions/?id='+encodeURIComponent(id);
}

// Never assume file access without a confirmed permission.
export const hasFileSchemeAccess=async api=>Boolean(await api.extension?.isAllowedFileSchemeAccess?.());
