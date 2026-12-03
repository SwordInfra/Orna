# Account-owned local library isolation (#204)

Status: scoped runtime, domain services, page access and offscreen cache
paths are implemented and covered by dedicated tests. The production worker
still uses the legacy controller until the recovery flow and activation
are complete. The staged isolated worker is exercised by a disposable
real Chromium fixture; do not merge or release this draft.

## Storage contract

- Each account owns a durable namespace keyed by the verified account ID.
  Guest has a separate namespace. Neither access-token expiry nor rotation
  changes ownership; sign-out locks the account instead of deleting its data.
- A scoped storage handle is bound to the active account and authentication
  epoch. Every read verifies that epoch before and after the asynchronous
  storage operation; writes are physically routed to the original namespace.
  Sign-in, explicit sign-out and confirmed revocation change the persisted
  epoch atomically with the credential transition. Even a guest -> account ->
  guest transition invalidates old guest handles. Cloud credentials never
  enter library namespaces.
- Individual book keys, membership index, categories, cover status, cloud
  catalog/progress state, PDF archive state, and pending mutations are
  isolated. Cover-cache keys must also include account owner and record ID.
- Physical namespace separation is not disk encryption. Someone controlling
  the OS/browser profile can access its storage and native browser history.
  Orna does not remove source PDF files or control external reader tabs.

## Legacy shared data

The V1 library did not record ownership and remained visible after logout.
A current credential or a cached cloud user ID is not reliable proof of
ownership of every legacy record. The foundation copies legacy library keys
to a locked quarantine namespace; it does not assign them to the current
account or guest. Copy plus layout marker is committed before cleanup. A
failed cleanup is retried without re-importing obsolete root data.

Before activation, implement a reviewed recovery experience for ambiguous
legacy records, including local-only records and pending changes. Do not
silently expose them to a different account or discard them. Legacy cover
blobs also need safe migration or regeneration. The current production
library layout is unchanged until this cutover is complete.

## Runtime and page integration

The library controller is shared by the current worker and the new scoped
router. The router registers MV3 event listeners once and binds each controller
to a verified access epoch. Account transitions invalidate network requests,
native/session caches and stale messages. Cloud services may read the active
credential but cannot mutate it; scoped storage cannot enumerate raw data.
An opaque access ID accompanies record, sync and PDF commands. Pages discard
their DOM and reload on identity transition; a delayed response is rejected
rather than rendered or exported. Native PDF opens revalidate the lease before
focusing or opening a browser tab.

Cover blobs use owner-qualified keys. The offscreen renderer obtains and
checks its lease through trusted worker messages (offscreen documents have
no storage.local API). Source records are verified before rendering. Cloud
PDF uploads, catalog/progress operations and metadata share a scope-bound
fetch and abort signal. Old jobs can never write into a different namespace.

## Remaining integration and release gates

1. Implement a reviewed legacy recovery flow, including ambiguous local-only
   records and pending mutations. Safe quarantine is not recovery. Validate
   migration and user experience before activation.
2. Switch production startup to the scoped router and initialize the layout
   with trusted-context-only storage access. Update all existing upgrade and
   real Edge/Chrome acceptance fixtures to use the active library contract.
3. Run the full Linux CI suite including the new disposable Chromium
   isolation fixture. Repeat branded Edge/Chrome acceptance after activation,
   including restart, offline logout, same-account restoration and no stale
   cross-account uploads. No production release until #204 and #203 pass.
