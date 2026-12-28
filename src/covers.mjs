import {hasFileSchemeAccess} from './browser/identity.mjs';
/*
 * Local first-page thumbnails for explicitly enrolled PDFs only.
 * No document bytes are persisted: only a small JPEG thumbnail in IndexedDB.
 * This module runs exclusively in an extension document, never in a web page.
 */
import {readPdfData} from './cover-transfer.mjs';

import {getCoverBlob,putCover,removeCover} from './cover-cache.mjs';
const defaultCache={getCoverBlob,putCover,removeCover};
export {getCoverBlob,putCover,removeCover} from './cover-cache.mjs';
const SCALE_MAX = { width: 126, height: 170 };

export async function canRenderCover(url) {
  if (url.startsWith('file:')) {
    return hasFileSchemeAccess(chrome);
  }
  const parsed = new URL(url);
  const origin = parsed.protocol + '//' + parsed.hostname + '/*';
  return chrome.permissions.contains({ origins: [origin] });
}
function canvasJpeg(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('封面编码失败')), 'image/jpeg', 0.72);
  });
}
const jobs = new Map();
export async function ensureCover(book, { permissionChecked = false, onPageCount, onProgress, needPageCount = false, sourceUrl = book.url, cloudSource = false, signal,cache=defaultCache,cacheIdentity=book.id } = {}) {
  if (book?.kind === 'web') throw new Error('网页无需生成 PDF 封面');
  if (!book?.tracked || !book.id) throw new Error('只支持已添加的记录');
  if (jobs.has(cacheIdentity)) return jobs.get(cacheIdentity);
  const job = (async () => {
    signal?.throwIfAborted();
    const saved = await cache.getCoverBlob(book.id);
    signal?.throwIfAborted();
    if (saved && !needPageCount) return saved;
    // Offscreen documents have chrome.runtime only, so the service worker
    // validates the required site/file permission BEFORE dispatching work.
    if (!permissionChecked && !await canRenderCover(book.url)) {
      throw new Error('未授权读取 PDF；请在「设置 → 访问权限」中授权，或开启本地文件访问权限。');
    }
    const data = await readPdfData(sourceUrl,{onProgress,credentials:cloudSource?'omit':'include',signal});
    // Generate the thumbnail from a separate copy without disturbing the open document.
    signal?.throwIfAborted();
    const {getDocument,GlobalWorkerOptions}=await import('../vendor/pdf.mjs');
    signal?.throwIfAborted();
    GlobalWorkerOptions.workerSrc=chrome.runtime.getURL('vendor/pdf.worker.mjs');
    const task = getDocument({
      data, isEvalSupported: false, useSystemFonts: true,
      cMapUrl: chrome.runtime.getURL('vendor/cmaps/'),
      standardFontDataUrl: chrome.runtime.getURL('vendor/standard_fonts/'),
      wasmUrl: chrome.runtime.getURL('vendor/wasm/'),
      iccUrl: chrome.runtime.getURL('vendor/iccs/'),
      useWorkerFetch: false
    });
    let pdf,cleanup;
    const destroy=()=>cleanup??=(task.destroy().catch(error=>console.warn('PDF cleanup failed:',error)));
    const abort=()=>{void destroy();};
    signal?.addEventListener('abort',abort,{once:true});
    try {
      signal?.throwIfAborted();
      pdf = await task.promise;
      signal?.throwIfAborted();
      onPageCount?.(pdf.numPages);
      if (saved) return saved;
      const page = await pdf.getPage(1);
      const viewport = page.getViewport({ scale: 1 });
      const scale = Math.min(SCALE_MAX.width / viewport.width, SCALE_MAX.height / viewport.height, 1);
      const scaled = page.getViewport({ scale: Math.max(scale, 0.1) });
      const canvas = document.createElement('canvas');
      // 2x output for sharpness, still a small thumbnail.
      canvas.width = Math.max(1, Math.round(scaled.width * 2));
      canvas.height = Math.max(1, Math.round(scaled.height * 2));
      const context = canvas.getContext('2d', { alpha: false });
      if (!context) throw new Error('Canvas 不可用');
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({
        // The hidden offscreen document does not receive animation frames.
        // PDF.js print intent schedules rendering without requestAnimationFrame.
        intent: 'print',
        canvasContext: context,
        canvas,
        viewport: page.getViewport({ scale: Math.max(scale, 0.1) * 2 })
      }).promise;
      signal?.throwIfAborted();
      const blob = await canvasJpeg(canvas);
      signal?.throwIfAborted();
      await cache.putCover(book.id, blob);
      if(signal?.aborted){await cache.removeCover(book.id);signal.throwIfAborted();}
      return blob;
    } finally {
      // PDF.js 6 owns cleanup on the loading task, not PDFDocumentProxy.
      signal?.removeEventListener('abort',abort);
      await destroy();
    }
  })();
  jobs.set(cacheIdentity, job);
  try { return await job; }
  finally { jobs.delete(cacheIdentity); }
}
export async function coverObjectUrl(book, { generate = false,cache=defaultCache,cacheIdentity=book.id } = {}) {
  const blob = generate ? await ensureCover(book,{cache,cacheIdentity}) : await cache.getCoverBlob(book.id);
  return blob ? URL.createObjectURL(blob) : null;
}
