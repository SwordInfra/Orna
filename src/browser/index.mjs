import {browserKind,extensionSettingsUrl,supportsVisualProgress} from './identity.mjs';
import {edgeNativeProgress} from './edge.mjs';
import {createChromeVisualProgress} from './chrome-visual-progress.mjs';

export function getBrowserAdapter(userAgent=globalThis.navigator?.userAgent||''){
  return {
    extensionSettingsUrl:id=>extensionSettingsUrl(id,userAgent),
    nativeProgress:browserKind(userAgent)==='edge'?edgeNativeProgress:null,
    visualProgress:supportsVisualProgress(userAgent)?createChromeVisualProgress:null
  };
}
