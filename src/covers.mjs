/*
 * Local first-page thumbnails for explicitly enrolled PDFs only.
 * No document bytes are persisted: only a small JPEG thumbnail in IndexedDB.
 * This module runs exclusively in an extension document, never in a web page.
 */
import { getDocument, GlobalWorkerOptions } from '../vendor/pdf.mjs';

GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('vendor/pdf.worker.mjs');
const DATABASE = 'weblibrary-covers';
const STORE = 'covers';
const MAX_BYTES = 96 * 1024 * 1024;
const SCALE_MAX = { width: 126, height: 170 };

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => { request.result.createObjectStore(STORE); };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

async function txStore(mode, apply) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const operation = apply(tx.objectStore(STORE));
    // Never report success on request.onsuccess: the write transaction may
    // still be uncommitted when UI immediately tries to reload the cover.
    let result;
    operation.onsuccess = () => { result = operation.result; };
    operation.onerror = () => reject(operation.error);
    tx.onerror = () => { db.close(); reject(tx.error); };
    tx.onabort = () => { db.close(); reject(tx.error); };
    tx.oncomplete = () => { db.close(); resolve(result); };
  });
}

export async function getCoverBlob(id) {
  return txStore('readonly', store => store.get(id));
}
export async function removeCover(id) {
  return txStore('readwrite', store => store.delete(id));
}
export async function putCover(id, blob) {
  return txStore('readwrite', store => store.put(blob, id));
}
export async function canRenderCover(url) {
  if (url.startsWith('file:')) {
    return chrome.extension.isAllowedFileSchemeAccess();
  }
  const parsed = new URL(url);
  const origin = parsed.protocol + '//' + parsed.hostname + '/*';
  return chrome.permissions.contains({ origins: [origin] });
}
export function requestCoverPermission(url) {
  if (url.startsWith('file:')) return chrome.extension.isAllowedFileSchemeAccess();
  const parsed = new URL(url);
  const origin = parsed.protocol + '//' + parsed.hostname + '/*';
  // Call this directly from the user gesture handler, before awaiting another API.
  return chrome.permissions.request({ origins: [origin] });
}

async function readPdfData(url) {
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      credentials: 'include',
      redirect: 'follow'
    });
    if (!response.ok) throw new Error('文件读取失败 (' + response.status + ')');
    if (Number(response.headers.get('content-length') || 0) > MAX_BYTES) {
      throw new Error('PDF 体积过大，暂不生成封面');
    }
    if (!response.body) {
      const bytes = await response.arrayBuffer();
      if (bytes.byteLength > MAX_BYTES) throw new Error('PDF 体积过大');
      return new Uint8Array(bytes);
    }
    const chunks = [];
    let total = 0;
    const reader = response.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_BYTES) throw new Error('PDF 体积过大，暂不生成封面');
        chunks.push(value);
      }
    } finally { await reader.cancel().catch(() => {}); }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return bytes;
  } finally { clearTimeout(deadline); }
}

function canvasJpeg(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('封面编码失败')), 'image/jpeg', 0.72);
  });
}
const jobs = new Map();
export async function ensureCover(book, { permissionChecked = false } = {}) {
  if (book?.kind === 'web') throw new Error('网页无需生成 PDF 封面');
  if (!book?.tracked || !book.id) throw new Error('只支持已添加的记录');
  if (jobs.has(book.id)) return jobs.get(book.id);
  const job = (async () => {
    const saved = await getCoverBlob(book.id);
    if (saved) return saved;
    // Offscreen documents have chrome.runtime only, so the service worker
    // validates the required site/file permission BEFORE dispatching work.
    if (!permissionChecked && !await canRenderCover(book.url)) {
      throw new Error('未授权读取 PDF；请点击「生成封面」授权访问。');
    }
    const data = await readPdfData(book.url);
    // Keep the native reader untouched; PDF.js runs only on a transient copy for thumbnailing.
    const task = getDocument({
      data, isEvalSupported: false, useSystemFonts: true,
      cMapUrl: chrome.runtime.getURL('vendor/cmaps/'),
      standardFontDataUrl: chrome.runtime.getURL('vendor/standard_fonts/'),
      wasmUrl: chrome.runtime.getURL('vendor/wasm/'),
      iccUrl: chrome.runtime.getURL('vendor/iccs/'),
      useWorkerFetch: false
    });
    let pdf;
    try {
      pdf = await task.promise;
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
      const blob = await canvasJpeg(canvas);
      await putCover(book.id, blob);
      return blob;
    } finally {
      // PDF.js 6 owns cleanup on the loading task, not PDFDocumentProxy.
      await task.destroy().catch(error => console.warn('PDF cleanup failed:', error));
    }
  })();
  jobs.set(book.id, job);
  try { return await job; }
  finally { jobs.delete(book.id); }
}
export async function coverObjectUrl(book, { generate = false } = {}) {
  const blob = generate ? await ensureCover(book) : await getCoverBlob(book.id);
  return blob ? URL.createObjectURL(blob) : null;
}
