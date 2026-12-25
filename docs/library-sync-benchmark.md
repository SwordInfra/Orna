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

## Reproduce

Run `npm ci` and `node scripts/benchmark-library-sync.mjs`. To select sizes,
use `BENCH_RECORDS=100,500 node scripts/benchmark-library-sync.mjs`. To compare
with the parent, copy just the benchmark script to a checkout of `753246f`.
Each run uses synthetic URLs, a disposable account, the production storage
router, fake-indexeddb and an in-process server with 20 records per page.
A fresh sync client starts each phase. No live credentials or user data are used.

### Results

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
Large restores still compare membership per page. A changed sync still reads
and saves the account's catalog blob, so its cost can grow with library size.
