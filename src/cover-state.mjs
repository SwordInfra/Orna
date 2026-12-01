// Increment when an old rendering failure warrants one automatic retry.
export const COVER_RENDERER_VERSION = 3;

export function shouldRecoverCover(status, { missing = false, missingPageCount = false } = {}) {
  if (!status || status.state === 'rendering') return true;
  if (status.state === 'error') return status.rendererVersion !== COVER_RENDERER_VERSION;
  if (status.state === 'permission-required') return true;
  return status.state === 'ready' && (missing || (missingPageCount && status.rendererVersion !== COVER_RENDERER_VERSION));
}
