// Research fixture only: never included in the production payload.
import * as pdfjs from '../vendor/pdf.mjs';
pdfjs.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('vendor/pdf.worker.mjs');
const api = globalThis.browser?.mimeHandler ?? chrome.mimeHandler;
const record = async result => chrome.storage.local.set({ result });
let info;
try {
  const { eligible, fail } = await chrome.storage.local.get(['eligible', 'fail']);
  const explicit = new URL(location.href).searchParams.get('source');
  if (!explicit) info = await api.getStreamInfo();
  if (!eligible) {
    await record({ state: 'denied', originalUrl: info?.originalUrl });
    if (info) await api.abortAndFallbackToNativeHandler();
  } else {
    const started = performance.now();
    const source = info?.streamUrl ?? explicit;
    const response = await fetch(source);
    if (!response.ok) throw Error('HTTP '+response.status);
    const data = await response.arrayBuffer();
    const byteLength = data.byteLength;
    if (fail && info) {
      await record({ state: 'fallback', originalUrl: info.originalUrl, bytes: byteLength });
      await api.abortAndFallbackToNativeHandler();
    } else {
      const task = pdfjs.getDocument({ data, isEvalSupported: false,
        cMapUrl: chrome.runtime.getURL('vendor/cmaps/'), cMapPacked: true,
        standardFontDataUrl: chrome.runtime.getURL('vendor/standard_fonts/'),
        wasmUrl: chrome.runtime.getURL('vendor/wasm/'), iccUrl: chrome.runtime.getURL('vendor/iccs/') });
      const doc = await task.promise;
      const originalUrl = info?.originalUrl ?? explicit;
      const pageNumber = Number(new URL(originalUrl).hash.match(/^#page=(\d+)$/)?.[1] ?? 1);
      const page = await doc.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1 });
      const canvas = document.querySelector('canvas');
      canvas.width = viewport.width; canvas.height = viewport.height;
      await page.render({ canvas, viewport }).promise;
      const text = (await page.getTextContent()).items.map(x => x.str).join(' ');
      await record({ state: 'rendered', originalUrl, embedded: info?.embedded ?? false,
        page: pageNumber, total: doc.numPages, text, bytes: byteLength,
        firstPageMs: Math.round(performance.now()-started) });
      // A second render demonstrates direct progress without native internals.
      const next = await doc.getPage(pageNumber === 1 ? 2 : 1);
      const before = performance.now();
      await next.render({ canvas, viewport: next.getViewport({scale:1}) }).promise;
      await record({ state: 'advanced', originalUrl, page: next.pageNumber,
        initialPage: pageNumber, total: doc.numPages, text, bytes: byteLength,
        firstPageMs: Math.round(before-started), nextPageMs: Math.round(performance.now()-before) });
      await task.destroy();
    }
  }
} catch (error) {
  await record({ state:'error', originalUrl:info?.originalUrl, message:String(error) });
}
