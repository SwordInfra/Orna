# Incremental catalog synchronization (#328)

## Which changes need a sync?

For each account, IndexedDB stores a small checkpoint in the existing state
store. A change to a book's catalog fields, field timestamps, identity or
membership advances `libraryRevision` in the transaction that saves the change.
Crossing the reading threshold counts. Page movements within the same reading
state, cover work and routine sync timestamps leave that revision alone.

A completed reconciliation saves `syncedRevision` with the confirmed pull cursor.
The next sync requests the server delta and rechecks the checkpoint. An empty
response and equal revisions skip the book list, catalog blob and all catalog
writes. This also works across worker restarts. Individual enrollments and
edits accumulate up to 128 distinct IDs. A small edit or a single page of
updates to known books reads only those local records. New local PDFs use their
enrollment UUID for cloud identity from the start. The account's previously
validated source identities supply reusable keys. A new identity is hashed once.
The local book ID used for targeted reads stays out of wire payloads.

On first use, after interruption, or when a complete list of changes is
unavailable, the client reconciles the library. Examples include category
changes, deletions, duplicate identities, a larger backlog and remote additions.
Each downloaded page and its cursor commit together. A push journals mutation
IDs before sending and saves the acknowledgement before any subsequent request.
A failure, conflict, pending operation or quota rejection prevents an idle skip.
A concurrent catalog edit fails the stale commit and leaves the edit available
for retry. Credential, consent, account reset and cursor checks still apply.

PDF metadata backfill checks a single catalog snapshot for missing page counts
and covers. With all entries complete it skips local books and network calls.
Missing values may require one local scan. Uploads recheck the source and
account. Cover downloads, PDF transfers and reading-progress sync run separately.

## Restoring a new device

For a page of up to 20 distinct new keys, the client validates the rows
concurrently and updates the in-memory source index. It queues the new books
together in one IndexedDB transaction with their order, counts, categories,
catalog rows and cursor. An insert collision, stale revision or wrong starting
cursor aborts the page. Notifications carry the new books and a catalog
invalidation. There is no growing membership array in these notifications.

The existing state store holds temporary pages by account and cursor. Readers
combine them with the last saved catalog and check that the cursors connect.
After a restart the client can resume at the last committed cursor. A normal
catalog save folds the pages into one value and removes them atomically.
Existing keys, deletions, pending writes and local ID migrations use the
ordinary reconciliation path. A cursor reset replaces the old baseline before
appends resume. Only a completed reconciliation can mark the account clean.

## Reproduce

Run `npm ci` and `node scripts/benchmark-library-sync.mjs`. To select sizes,
use `BENCH_RECORDS=100,500 node scripts/benchmark-library-sync.mjs`. Copy the current
benchmark script to a checkout of `c887b47` to measure the previous page writes,
or to `753246f` to compare with the original client.
Each run uses synthetic URLs, a disposable account, the production storage
router, fake-indexeddb and an in-process server with 20 records per page.
A fresh sync client starts each phase. No live credentials or user data are used.

### Initial restore before and after page appends

The paired values compare `c887b47` with page appends on Node
24.24.0. The script counts IndexedDB requests inside the storage router,
including reads made during a write. Each duration is a single sample.

| Books | Restore (ms) | Membership reads | Membership rows returned | Catalog rows written, including temporary pages |
|---:|---:|---:|---:|---:|
| 100 | 144.99 → 37.85 | 11 → 1 | 500 → 0 | 400 → 200 |
| 500 | 513.87 → 116.05 | 51 → 1 | 12,500 → 0 | 7,000 → 1,000 |
| 1,000 | 1,429.06 → 380.05 | 101 → 1 | 50,000 → 0 | 26,500 → 2,000 |
| 5,000 | 30,859.86 → 1,502.02 | 501 → 1 | 1,250,000 → 0 | 632,500 → 10,000 |

The one membership read sees an empty local account. For 5,000 books, both
versions still fetch and commit 250 pages and perform one final save. Each
catalog entry is now written once in a page and once in the final catalog.
An unchanged sync still performs two checkpoint reads, one server request,
zero digests and zero catalog or record reads and writes.

In an isolated headless Chromium 149 page using the production IndexedDB
router, median restore time across three runs per version fell from 45.40 s
to 10.24 s for 5,000 synthetic online PDFs. After closing and reopening the
database, the first unchanged pull took 2.8 ms at the median. Each run ended
with the expected 5,001 books after adding and renaming a local PDF. The
server was simulated. These figures exclude network latency, the background
scheduler, the open library view's own refreshes, and separate progress,
cover and PDF transfers.

### Earlier results for revision checks and key reuse (753246f → c887b47)

Node 24.24.0, Linux. Each cell shows one baseline and one candidate sample in
milliseconds. Timings vary with host load. API counters measure calls at the
storage boundary. These measurements exclude real network and browser latency.

| Books | Initial restore | Unchanged catalog | Complete PDF metadata | Rename one | Add one |
|---:|---:|---:|---:|---:|---:|
| 100 | 83.93 → 144.08 | 22.30 → 0.96 | 77.44 → 1.33 | 23.19 → 14.75 | 26.77 → 5.72 |
| 500 | 855.98 → 643.57 | 185.46 → 0.53 | 902.06 → 3.07 | 112.39 → 196.42 | 103.51 → 30.58 |
| 1,000 | 2,609.94 → 1,867.69 | 164.04 → 0.49 | 3,184.12 → 4.36 | 211.10 → 34.44 | 202.05 → 35.41 |
| 5,000 | 50,201.26 → 36,439.22 | 837.97 → 0.27 | 113,986.74 → 23.24 | 1,450.63 → 263.30 | 1,136.98 → 211.44 |

| Books | Restore digests | Idle digests | Complete metadata catalog reads |
|---:|---:|---:|---:|
| 100 | 500 → 100 | 300 → 0 | 101 → 1 |
| 500 | 7,500 → 500 | 1,500 → 0 | 501 → 1 |
| 1,000 | 27,500 → 1,000 | 3,000 → 0 | 1,001 → 1 |
| 5,000 | 637,500 → 5,000 | 15,000 → 0 | 5,001 → 1 |

The idle catalog path used two checkpoint reads, one incremental server call
and zero full reads or writes. An ordinary rename used zero digests. An
enrollment used one. Both read one book and wrote twice, once before the push
and once on acknowledgement. The 100-book restore was slower in this sample.
At this stage large restores still compared membership per page. Even after
the page optimization a local edit that requires a push reads and saves the
account's catalog, so that cost can still grow with library size.
