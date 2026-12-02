// Increment when an old rendering failure warrants one automatic retry.
export const COVER_RENDERER_VERSION = 4;

export function shouldRecoverCover(status, { missing = false, missingPageCount = false } = {}) {
  if (!status || status.state === 'rendering') return true;
  if (status.state === 'error') return status.rendererVersion !== COVER_RENDERER_VERSION;
  if (status.state === 'permission-required') return true;
  return status.state === 'ready' && (missing || (missingPageCount && status.rendererVersion !== COVER_RENDERER_VERSION));
}

// A cached legacy thumbnail can be valid even though its total is absent.
// Recover on demand or once when a cloud metadata backfill needs the count.
export function missingCoverPageCount(book,status) {
  const valid=n=>Number.isSafeInteger(n)&&n>0;
  return book.kind!=='web'&&
    !(book.pdfMetadata?.url===book.url&&valid(book.pdfMetadata.pageCount))&&
    !(status?.url===book.url&&valid(status.pageCount))&&
    !valid(book.progress?.pageCount);
}

// Retry the specific failure recorded by older Safari experimental builds,
// without re-rendering successful covers or retrying unrelated failures.
export function needsSafariCoverRetry(status) {
  return ['error','web-fallback'].includes(status?.state) &&
    status.error==='Cover rendering is not supported by this browser yet';
}
