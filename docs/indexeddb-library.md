# Account-scoped IndexedDB library (#244, #246)

## Stage 1: transactional storage core

`src/indexeddb-library.mjs` defines the new library database and the
account-bound access layer. It is not activated by the production worker
or pages yet. No user data is copied or removed in this stage; the existing
`chrome.storage.local` library remains authoritative until cutover.

- One record per stable owner and record ID. Native compound indexes cover
  reading status, category, source, and newest-first order. The membership
  ordinal preserves stable ordering for ties. Only boundary timestamp groups
  are expanded to reproduce the current locale-aware ID tie ordering.
- Per-owner transactional counts supply global, status, category and combined
  filter totals without counting all matching index entries on each read.
  Ordinary page progress updates write the record and revision, not the
  count summary or membership ordinal. Changes to counted dimensions update
  the relevant buckets. Counts can grow with category cardinality, so this
  is not an unconditional constant-size structure.
- A mutation can atomically commit records, deletions, library metadata
  (shelves, cover statuses and cloud synchronization state), count changes
  and revision. An expected revision supports stale-writer rejection. Reads
  of a page and its counts/revision share a read transaction. Unchanged
  writes do not increment the revision. Success is reported after transaction
  completion, not after a request succeeds.
- Scope is captured from the existing account lease; every transaction
  checks that lease before and after the database operation. Keys and index
  ranges always include the owner. A logout/epoch change rejects stale
  results. This is application-level isolation, not encryption. A write
  already committed under the old owner cannot be rolled back by a later
  epoch change; the integration must serialize writer lifecycle and
  cutover with account transitions, including re-login to the same owner.
- Exact title/URL substring matching retains the existing semantics and
  scans the owner's records. Deep-page cursor advances and exceptionally
  large equal-timestamp groups are also not constant-time. A full list
  accessor is provided for existing consumers that need it.

## Verification

```sh
node --test test/indexeddb-library.test.mjs
node test/browser-indexeddb-library.mjs
```

The first suite uses a dev-only IndexedDB implementation for deterministic
transaction and fault-injection coverage. The second uses the actual browser
IndexedDB in a disposable MV3 fixture and is included in the existing Linux
browser CI. No production account, network or data is required. Tests cover
record/metadata atomicity, revision conflict, all source/category/status
combinations, global counts, locale-sensitive ties, substring search,
concurrent writes, account isolation, restart and injected quota failure
after a record write. They also verify that a page-progress update does not
rewrite aggregate counts.

## Remaining stages

1. Idempotent, restart-safe per-owner import, verification and durable
   cutover marker; preserve old bytes until verification, then clean up.
   No steady-state dual writes. Include quarantined data isolation, actual
   quota errors and fault recovery in migration acceptance.
2. Integrate scoped library storage and all writers, including cloud
   catalog/progress/PDF synchronization and Reader. Coordinate transactions,
   ownership transitions and committed change notifications with durable
   revisions; no page sees a partial sync commit.
3. Query-based library and Popup UI with global filtering, exact ordering
   and page-sized materialization. Validate search and deep pages. Re-run
   #245's real browser capacity and performance matrix before production
   activation. Existing microbenchmark results in #244/#246 are not
   end-to-end page readiness or a storage-capacity guarantee.

No manifest version, extension permissions, browser distribution policy,
or production storage schema has changed in this stage.
