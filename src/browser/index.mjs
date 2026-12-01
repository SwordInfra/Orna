import {browserKind,extensionSettingsUrl} from './identity.mjs';
import {edgeNativeProgress} from './edge.mjs';

export function getBrowserAdapter(userAgent=globalThis.navigator?.userAgent||''){
  return {
    extensionSettingsUrl:id=>extensionSettingsUrl(id,userAgent),
    nativeProgress:browserKind(userAgent)==='edge'?edgeNativeProgress:null
  };
}
