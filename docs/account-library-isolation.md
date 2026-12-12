# Account-owned local library isolation (#204)

Status: account isolation is active in the candidate worker. The development
baseline is the account-scoped library layout V1; no automatic assignment of
unowned historical records is supported. PR acceptance must finish
before merge and no new production version is published yet.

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

No legacy records, cache rows, progress or pending mutations are replayed,
even when the old cache names the current account. Cloud Sync fetches the
account's existing server data through its normal path. The old shared
bytes and cover blobs remain locked, not deleted. The library does not expose
internal quarantine state; initial cloud synchronization shows only transient
progress or an actionable sync failure. No bulk reassignment or compatibility wizard is
provided. Manual backup import is no longer supported. Existing active scoped records are retained; previously quarantined data remains isolated.

## Runtime and page integration

The library controller requires bound account services; the production worker
has no shared-storage or unscoped cover fallback. The router registers MV3
event listeners once and binds each controller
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

## Activation and release gates

The production worker initializes the namespace before accepting library
commands and restricts storage access to trusted extension contexts. Login
maintenance runs independently of library readiness. Legacy credentials
without a verified identity cannot open a library; the account page can
verify them or sign out. Existing V1 record format is unchanged; the separate
account-layout marker governs the new ownership baseline. Downgrades to the
shared-layout extension are unsupported.

Real-browser upgrade tests verify that pre-isolation bytes remain intact
but inaccessible from the active library. Newly created scoped records,
covers, categories and progress must survive restart and subsequent upgrades.
The new browser isolation regression uses the actual candidate worker.
The guest-to-account merge and lossless offline reconciliation remain #203.
No version bump or release until both issues pass acceptance.
