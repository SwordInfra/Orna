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

## Stage 2: restart-safe legacy migration

`src/indexeddb-migration.mjs` implements per-owner migration, but is not
called by the production worker yet. The integration must hold a genuine
exclusive writer/lifecycle barrier before entering migration and until
the durable cutover has been observed. A callback assertion is required;
it does not itself acquire a cross-context lock. The active account lease
is checked throughout. The old quarantine namespace is intentionally
left unchanged and never imported into an active account.

| Durable phase | Source of truth | Recovery after interruption |
| --- | --- | --- |
| No marker | Legacy scoped storage | Validate and import again |
| `copied` | Legacy scoped storage (writes quiesced) | Verify unchanged source, commit cutover |
| `committed` | IndexedDB | Verify and remove only remaining old keys |
| `complete` | IndexedDB | No further import or cleanup |

The legacy record index, every referenced record, categories and cloud
synchronization state are validated before import. Null deletion tombstones
are not imported. One bounded legacy-owner snapshot is imported in a
single IndexedDB transaction; records, counts, metadata and the copied
marker commit together after readback verification. The legacy source is
read again before cutover. A SHA-256 manifest of individual canonical JSON
values is persisted with the marker, so cleanup can recognize partially
removed source keys without re-importing old values or trusting a stale
source. Cleanup removes up to 256 keys per call and is retryable. After
cleanup the compact complete marker replaces the manifest. Existing
destination data without a migration marker, malformed source data or
unexpected source changes fail closed; no automatic conflict resolution
or deletion is attempted. A failed import transaction leaves the old
store untouched. Any new authoritative IndexedDB writes after cutover
survive cleanup retries.

The migration is lazy per active owner; inactive accounts and credentials,
device preferences and quarantined records are not modified. The old
store is currently capped by Chrome's storage quota, and the import uses
a whole-owner snapshot rather than staging unbounded multi-account
payloads. Very large legacy owners and real browser storage-pressure
failures still need qualification. Downgrade to pre-cutover extension
versions after deletion is not a supported fallback.

Verify:

```sh
node --test test/indexeddb-library.test.mjs test/indexeddb-migration.test.mjs
node test/browser-indexeddb-library.mjs
```

Unit tests inject a transaction failure, stop after copying, interrupt
cleanup, reopen the database, check duplicate migration and preserve
newer target edits. They also cover invalid source, changed legacy
values, empty libraries, metadata, pathless PDFs and account switches.
The existing real Chromium fixture now exercises a 700-record legacy
migration, interrupted cleanup and resumption after reopening.

## Remaining stages

1. Integrate scoped library storage and all writers, including cloud
   catalog/progress/PDF synchronization and Reader. Establish the actual
   exclusive legacy-writer barrier, prevent opening legacy handles after
   cutover, and coordinate ownership transitions and committed change
   notifications with durable revisions. No page sees a partial sync
   commit; no steady-state dual writes.
2. Query-based library and Popup UI with global filtering, exact ordering
   and page-sized materialization. Validate search and deep pages. Re-run
   #245's real browser capacity and performance matrix before production
   activation. Existing microbenchmark results in #244/#246 are not
   end-to-end page readiness or a storage-capacity guarantee.

No manifest version, extension permissions, browser distribution policy,
or production storage route has changed in this stage.
