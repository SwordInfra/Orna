// Increment when an old rendering failure warrants one automatic retry.
export const COVER_RENDERER_VERSION = 3;

export function shouldRecoverCover(status, { missing = false, missingPageCount = false } = {}) {
  if (!status || status.state === 'rendering') return true;
  if (status.state === 'error') return status.rendererVersion !== COVER_RENDERER_VERSION;
  if (status.state === 'permission-required') return true;
  return status.state === 'ready' && (missing || (missingPageCount && status.rendererVersion !== COVER_RENDERER_VERSION));
}

// A cached legacy thumbnail can be valid even though its total is absent.
// Recover only on demand from a displayed record, not on worker startup.
export function missingCoverPageCount(book,status) {
  const valid=n=>Number.isSafeInteger(n)&&n>0;
  return book.kind!=='web'&&
    !(book.pdfMetadata?.url===book.url&&valid(book.pdfMetadata.pageCount))&&
    !(status?.url===book.url&&valid(status.pageCount))&&
    !valid(book.progress?.pageCount);
}
