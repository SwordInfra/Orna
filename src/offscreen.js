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
    const report=progress=>{chrome.runtime.sendMessage({namespace:"orna-cover-progress",jobId:message.jobId,...progress}).catch(()=>{});};
    if (message.book.kind !== 'web') {
      let pageCount;
      let lastReport=0;
      try {
        await ensureCover(message.book, {
          permissionChecked:true,needPageCount:message.needPageCount,sourceUrl:message.sourceUrl,cloudSource:Boolean(message.sourceUrl),
          onProgress:bytes=>{const now=Date.now();if(now-lastReport>=1000){lastReport=now;report({bytes});}},
          onPageCount:count=>{pageCount=count;report({pageCount:count});}
        });
        return {ok:true,pageCount};
      } catch(error) {return {ok:false,pageCount,error:error?.message||String(error)};}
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
