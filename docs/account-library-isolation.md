# Account-owned local library isolation (#204)

Status: implementation foundation; the namespace must not be activated in the
worker or released until the runtime cutover and migration recovery flow are
complete and the browser acceptance tests pass.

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

## Remaining integration and release gates

1. Make the worker and all library consumers use the scoped storage API.
   Bind each queued operation, PDF transfer and cover job to its original
   lease; invalidate stale messages and pending responses. Keep credential
   access restricted to trusted extension contexts.
2. Scope cover cache keys; replace the active popup/library views on account
   transition, including search results, category dialogs and in-flight export.
3. Add restart-safe legacy recovery, validate native reader and same-account
   offline behavior, and ensure #203 only merges genuinely guest-owned data.
4. Run the full Linux CI suite and actual Edge/Chrome acceptance (offline
   logout, account switch, sign-in again, stale operations, no cross-account
   uploads, backup isolation). Do not publish a plugin version before #204 and
   #203 acceptance are complete.
