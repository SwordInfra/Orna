/* Offscreen MV3 document: DOM/Canvas/IndexedDB/Fetched PDF access.
 * Other Chrome extension APIs are deliberately unavailable here.
 * All host/file access checks are performed in the service worker first.
 */
import { ensureCover } from './covers.mjs';

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.namespace !== 'weblibrary-offscreen' || message?.type !== 'render-cover') return false;
  ensureCover(message.book, { permissionChecked: true })
    .then(() => sendResponse({ ok: true }))
    .catch(error => sendResponse({ ok: false, error: error?.message || String(error) }));
  return true;
});
