# Account-scoped IndexedDB library (#244, #246)

## Active storage and PDF enrollment

The worker activates the existing migration protocol for the current account
or guest. An inactive account stays untouched until it becomes active.
The popup and library wait for the worker to verify that cutover. The account
page remains available for recovery if one owner's data cannot be opened.

The compound address index uses the owner, tracked flag, source, original
address and membership ordinal. Private download URLs are never indexed.
The HTTPS cloud address resolves through the account catalog key. Web links keep exact
fragments. PDFs use the normalized address without a page fragment.
Local paths use file URLs. The first enrolled match wins in the same order
as before. A stale lease cannot read or write through a different owner.

The popup looks up just the active address or pasted link. The worker
rechecks the address and categories in one read/write transaction. It can
insert the book, update the counts, ordinal and revision, and create a
category atomically. Repeated Add keeps the existing record and progress.
With a new category the existing record can move. The committed event
contains the affected book and any category change. Neither the popup nor
the writer requests or broadcasts the complete membership array for an
ordinary enrollment. Insertion uses a bounded number of index lookups.
Database maintenance and category metadata still have a cost.

Bulk callers such as cover recovery and the Records view can read the
rows and metadata together. This avoids fetching every row again by ID.
Opening Records, full search, sorting and independent background jobs can
still process the entire library. See the [popup measurements](page-benchmark.md#popup-pdf-enrollment).

## Stage 1: transactional storage core

`src/indexeddb-library.mjs` defines the database and the account-bound access layer.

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
- Exact title/URL substring matching reads compact account-scoped search
  blocks before loading the matching page. Deep-page cursor advances and exceptionally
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

`src/indexeddb-migration.mjs` implements per-owner migration. The worker holds an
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

## Stage 3: cross-context storage routing

`src/indexeddb-routing.mjs` implements the account-bound storage facade
with existing `get/set/remove` semantics. The production application now
uses the facade and the worker prepares each active owner before serving requests.

- Each owner has one Web Locks name. Reads take a shared lock, mutations
  and migration take an exclusive lock. Each operation rechecks the
  durable migration phase while holding the lock and checks the captured
  account lease before and after use. Lock unavailability fails closed;
  no in-memory lock or unsafe migration fallback.
- With no marker, the legacy scoped storage remains authoritative.
  A copied marker blocks regular operations pending recovery. A committed
  or complete marker routes to IndexedDB even if cleanup fails. Existing
  routed handles do not retain a stale backend decision.
- A single revision-consistent snapshot reads requested keys. A patch
  combines book changes, membership/order and library metadata in one
  transaction, including cloud progress/catalog journal changes. Missing
  membership, unindexed records and mismatched identities are rejected.
  `bookIndex` is synthesized from authoritative rows, never persisted as
  a second copy. Membership reordering retains the old list semantics.
  Physical tombstone cleanup becomes a no-op after deletion in IndexedDB.
- Locking covers each storage call, not arbitrary domain read/modify/write
  sequences. Retain the worker mutation queue and coordinate account
  lifecycle transitions with it. The compatibility read of bookIndex
  materializes owner rows; this is not yet the optimized first-page query
  path. The application integration below supplies notifications and the
  account-epoch barrier.

Verification:

```sh
node --test test/indexeddb-routing.test.mjs
node test/browser-indexeddb-library.mjs
```

Tests cover record-store operations, exact membership ordering, direct
cloud-progress patches, cleanup failure and recovery, stale leases and
queued writes. The native Chromium regression uses two independent
extension documents and database connections and proves a migration
cannot overtake a held legacy write and a queued write reaches IndexedDB
after cutover.

## Stage 4: application integration and committed notifications

The worker's account services, cloud sync, reading-library pages, Popup,
and Reader use `openApplicationLibrary`. No production consumer opens
the raw legacy handle directly. The legacy storage remains authoritative
until the worker verifies and commits the migration. All subsequent reads and writes
route to IndexedDB.

- The account-epoch Web Lock is acquired in shared mode before each owner
  lock. Credential writes acquire it exclusively, so sign-in/out and
  credential changes cannot overlap an in-flight library operation.
  Network requests are never made while holding these locks.
- After a successful IndexedDB transaction, a scoped BroadcastChannel
  publishes revision and changed keys with old/new values. Same-context
  listeners receive the committed event directly. No additional durable
  event log or duplicate copy of records is created.
- A missed or out-of-order revision causes full invalidation. Focus and
  visibility changes reconcile the durable revision for pages, and the
  existing reading alarm does so for the worker. Legacy changes continue
  to use storage.onChanged. Reader revalidates policy after subscribing,
  on policy changes and on focus, with the existing periodic check.
- Account epoch changes invalidate old leases and remove private views.
  A failed transaction or an unchanged patch emits no commit event.
- The compatibility facade is intentionally not the final query path:
  reads of bookIndex still materialize the full owner index, and changed
  values can be large for bulk commits. This stage does not establish an
  end-to-end performance gain.

Verification:

```sh
node --test test/indexeddb-library-events.test.mjs test/account-library-controller.test.mjs test/schema-startup.test.mjs
node test/browser-indexeddb-library.mjs
```

The native two-page fixture explicitly migrates a synthetic account and
checks the real service and page adapters, committed record/metadata
notifications, Reader policy changes and logout invalidation. Unit tests
also exercise dropped notifications, revision gaps, failed writes, no-ops
and credential transitions waiting for an in-flight write.

## Activation and recovery

`src/worker-library.mjs` shares migration preparation within one authentication
epoch. A failed copy or source mismatch leaves the legacy records intact and
blocks enrollment until recovery. A committed owner continues on IndexedDB
if cleanup is interrupted. A later worker startup retries verified cleanup.
The two optional null states left by a reading reset are preserved during
verification and import. The original quarantine partition stays locked.

To test the worker gate, account transitions, address lookup, concurrent
adds, category rollback, and the absence of full membership reads, run

```sh
node --test test/schema-startup.test.mjs test/indexeddb-*.test.mjs test/record-enrollment.test.mjs test/popup-target.test.mjs test/account-library-controller.test.mjs
```

The native Windows and macOS retention harness reads through the application
lease and requires a committed database revision. Upgrade acceptance also
checks the historical pre-isolation quarantine. The current change does not
alter manifest permissions or publish a new extension version.

## Indexed record pages

The ordinary My Records view reads the selected page and global counts through
the active account lease. A single read transaction resolves shelves, handles
a deleted filter and clamps an out-of-range page. Timestamp ties at page
boundaries can require additional rows to preserve locale ordering. An update
to one book queries the visible page again. It does not refresh unchanged cover
or PDF status maps. Search reads only the selected status when filtered.
Narrowing a term can reuse matching candidates at the same revision within
the account lease. Clearing search drops this temporary cache.

Reading Activity and View all retain their independent reading-time ranking
and full snapshot. Cover recovery scans membership in batches of 512 with at
most four outstanding recovery jobs per pass. Foreground cover requests can
still proceed independently. A required legacy reading-status backfill still
rechecks all books under the write queue. No persistent index, permission or
migration change is needed.

See [browser measurements](page-benchmark.md#indexed-library-pages).
Production account timings and large-library capacity on Chrome and Edge
remain separate verification work.

## Search blocks in database version 3

The state store holds a derived projection per owner, reading status and
block of 256 membership positions. Each occupied slot stores ID, original
title and URL text, category, source, sort timestamps and ordinal. Only
tracked books participate. Exact matching uses the current locale and the
same title-space-URL rule as the full snapshot. Filters and pagination run
before reading full books. A broad match still needs to scan the relevant
blocks and order its matches. The index adds local storage and bounded
writes on edits. It is never synchronized or exported as a second library.

A rename updates one block. A status transition removes the previous slot
and writes the new one. A page change with unchanged search fields does
not write the index. Membership reordering rebuilds that owner's blocks.
The transaction includes records, search blocks, counts and revision.
The version upgrade builds blocks in batches of 512 within the upgrade
transaction. A failure aborts the upgrade. Existing books and revisions
are preserved. The first open after upgrade can take longer. A binary
pinned to database version 2 cannot reopen version 3. Use a compatible
forward fix for rollback and never delete the database to downgrade.
