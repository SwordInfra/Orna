// Browser identity is only needed for private browser capabilities and URLs.
export function browserKind(userAgent=globalThis.navigator?.userAgent||''){
  return /\bEdg\//.test(userAgent)?'edge':'chrome';
}
export function extensionSettingsUrl(id,userAgent=globalThis.navigator?.userAgent||''){
  return browserKind(userAgent)+'://extensions/?id='+encodeURIComponent(id);
}
