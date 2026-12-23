import {openApplicationLibrary} from './application-library.mjs';

// Only the worker owns cutover. All entry points share one preparation
// per authentication epoch, but retain their own lease and event channel.
export function createWorkerLibrary(open = openApplicationLibrary) {
  let prepared;
  async function migrate(lease) {
    try {
      await lease.migrate();
    } catch (error) {
      // Only a durable committed/complete marker yields a revision. If
      // cleanup failed, continue on IndexedDB and retry cleanup on the
      // next worker startup. Never serve a copied or unverified source.
      const revision = await lease.revision();
      if (!Number.isSafeInteger(revision) || revision < 1) throw error;
    }
  }
  return async raw => {
    const lease = await open(raw);
    try {
      if (prepared?.accessId !== lease.accessId) {
        prepared = {accessId:lease.accessId, ready:migrate(lease)};
      }
      const current = prepared;
      try { await current.ready; }
      catch (error) {
        if (prepared === current) prepared = undefined;
        throw error;
      }
      await lease.assertActive();
      return lease;
    } catch (error) {
      lease.dispose?.();
      throw error;
    }
  };
}
