import {browserKind,extensionSettingsUrl,supportsVisualProgress} from './identity.mjs';
import {edgeNativeProgress} from './edge.mjs';
import {createSafariProgressWriter} from './safari-persistence.mjs';
import {createSafariCoverRenderer} from './safari-cover.mjs';
import {createSafariAuthFlow} from './safari-auth.mjs';
import {createSafariGeometryProgress} from './safari-progress.mjs';
import {createChromeVisualProgress} from './chrome-visual-progress.mjs';

export function getBrowserAdapter(userAgent=globalThis.navigator?.userAgent||''){
  return {
    extensionSettingsUrl:id=>extensionSettingsUrl(id,userAgent),
    nativeProgress:browserKind(userAgent)==='edge'?edgeNativeProgress:null,
    visualProgress:supportsVisualProgress(userAgent)?createChromeVisualProgress:null,
    geometryProgress:browserKind(userAgent)==='safari'?createSafariGeometryProgress:null,
    confirmedProgress:browserKind(userAgent)==='safari'?createSafariProgressWriter:null,
    accountAuthorization:browserKind(userAgent)==='safari'?createSafariAuthFlow:null,
    coverRenderer:browserKind(userAgent)==='safari'?createSafariCoverRenderer:null
  };
}
