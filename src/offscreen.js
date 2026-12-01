/* Offscreen MV3 document: DOM/Canvas/IndexedDB/Fetched PDF access.
 * Other Chrome extension APIs are deliberately unavailable here.
 * All host/file access checks are performed in the service worker first.
 */
import { ensureCover, getCoverBlob, putCover, removeCover } from './covers.mjs';

import { generateWebCover } from './web-covers.mjs';

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.namespace !== 'weblibrary-offscreen') return false;
  if (message.type === 'remove-cover') {
    removeCover(message.bookId).then(() => sendResponse({ok:true})).catch(error => sendResponse({ok:false,error:error.message}));
    return true;
  }
  if (message.type !== 'render-cover') return false;
  const work = async () => {
    if (message.book.kind !== 'web') {
      let pageCount;
      await ensureCover(message.book, {permissionChecked:true,onPageCount:count=>pageCount=count});
      return {ok:true,pageCount};
    }
    if (await getCoverBlob(message.book.id)) return {ok:true, rich:true};
    const blob = await generateWebCover(message.book);
    if (blob) await putCover(message.book.id, blob);
    return {ok:true, rich:Boolean(blob)};
  };
  work().then(sendResponse)
    .catch(error => sendResponse({ ok: false, error: error?.message || String(error) }));
  return true;
});
