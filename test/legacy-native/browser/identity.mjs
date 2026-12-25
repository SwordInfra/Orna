import {browserKind} from '../../../src/browser/identity.mjs';
export {browserKind,extensionSettingsUrl} from '../../../src/browser/identity.mjs';

// Declaring this optional permission does not grant access to any tab.
export function supportsVisualProgress(userAgent=globalThis.navigator?.userAgent||''){
  return browserKind(userAgent)==='chrome'&&/\bChrome\//.test(userAgent);
}
export const hasVisualPermission=api=>api.permissions.contains({origins:['<all_urls>']});
