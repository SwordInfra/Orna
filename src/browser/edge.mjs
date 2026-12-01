import {resolveEdgeProgressDb} from '../edge-profile.mjs';
import {edgePdfRecordId,fetchNativeSnapshot,progressKeys,applyNativeProgress,prepareReaderHandoff} from '../native-progress.mjs';

// Keep Edge's private progress representation behind this capability.
export const edgeNativeProgress=Object.freeze({
  discover:resolveEdgeProgressDb,
  recordKey:edgePdfRecordId,
  keys:progressKeys,
  read:fetchNativeSnapshot,
  apply:applyNativeProgress,
  prepareHandoff:prepareReaderHandoff
});
