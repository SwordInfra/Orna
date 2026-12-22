// Deadlines measure inactivity rather than total transfer duration.
const MAX_BYTES = 96 * 1024 * 1024;
function idleDeadline(onTimeout, idleMs, timers) {
  let timer, stopped = false;
  function reset() {
    if (stopped) return;
    timers.clearTimeout(timer);
    timer = timers.setTimeout(() => { stopped = true; onTimeout(); }, idleMs);
  }
  reset();
  return {reset, stop(){ stopped = true; timers.clearTimeout(timer); }};
}

export async function readPdfData(url, {fetcher=fetch, timers=globalThis, idleMs=20000, onProgress, credentials='include',signal}={}) {
  const controller = new AbortController();
  const deadline = idleDeadline(() => controller.abort(new Error('PDF 下载停滞超时')), idleMs, timers);
  const abort=()=>controller.abort(signal.reason);
  if(signal?.aborted)abort();else signal?.addEventListener('abort',abort,{once:true});
  try {
    controller.signal.throwIfAborted();
    const cloud=credentials==='omit';
    const response = await fetcher(url, {method:'GET', signal:controller.signal, credentials, redirect:cloud?'error':'follow',
      ...(cloud?{cache:'no-store',referrerPolicy:'no-referrer'}:{})});
    controller.signal.throwIfAborted();
    if (!response.ok) throw new Error('文件读取失败 (' + response.status + ')');
    if (Number(response.headers.get('content-length') || 0) > MAX_BYTES) {
      throw new Error('PDF 体积过大，暂不生成封面');
    }
    if (!response.body) {
      const bytes = await response.arrayBuffer();
      controller.signal.throwIfAborted();
      if (bytes.byteLength > MAX_BYTES) throw new Error('PDF 体积过大');
      if (bytes.byteLength) onProgress?.(bytes.byteLength);
      return new Uint8Array(bytes);
    }
    const chunks = [];
    let total = 0;
    const reader = response.body.getReader();
    try {
      for (;;) {
        const {done,value} = await reader.read();
        controller.signal.throwIfAborted();
        if (done) break;
        if (!value.byteLength) continue;
        total += value.byteLength;
        if (total > MAX_BYTES) throw new Error('PDF 体积过大，暂不生成封面');
        deadline.reset();
        onProgress?.(total);
        chunks.push(value);
      }
    } finally { await reader.cancel().catch(() => {}); }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return bytes;
  } catch(error) {
    if (controller.signal.aborted) throw controller.signal.reason;
    throw error;
  } finally { deadline.stop();signal?.removeEventListener('abort',abort); }
}

// Reset the service worker watchdog only on actual transfer/parse progress.
export function createCoverWatchdog(onTimeout,{timers=globalThis,idleMs=45000}={}) {
  const deadline = idleDeadline(onTimeout,idleMs,timers);
  let bytes=0,pageCount;
  return {
    report(progress) {
      if (Number.isSafeInteger(progress.bytes) && progress.bytes>bytes) {
        bytes=progress.bytes;deadline.reset();
      }
      if (pageCount===undefined && Number.isSafeInteger(progress.pageCount) && progress.pageCount>0) {
        pageCount=progress.pageCount;deadline.reset();
      }
    },
    get pageCount(){return pageCount;},
    stop:deadline.stop
  };
}
