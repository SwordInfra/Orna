// Increment when an old rendering failure warrants one automatic retry.
export const COVER_RENDERER_VERSION = 2;

export function shouldRecoverCover(status, { missing = false } = {}) {
  if (!status || status.state === 'rendering') return true;
  if (status.state === 'error') return status.rendererVersion !== COVER_RENDERER_VERSION;
  if (status.state === 'permission-required') return true;
  return missing && status.state === 'ready';
}
