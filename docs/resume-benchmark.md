# Continue reading performance baseline

Baseline: 0.0.22, main commit `599442e`, 2026-12-01. Run the repeatable unit-level benchmark with:

```sh
node test/benchmark-resume.mjs > resume-benchmark.json
```

Each case primes the configuration, discards five warmup samples, then measures 30 opens. It invokes the real background and synchronization code but replaces browser storage with structuredClone, browser tabs with test doubles, and remote API responses with deterministic fixtures. The native capture case uses a read-only SQLite fixture. All cloud network delays are injected, not measured against production. No PDF is rendered, no production account is used. Raw samples, P50/P95, API counts and environment are reported. The benchmark asserts resume pages, cache hit/miss and API counts but has no brittle wall-time pass/fail thresholds. Real Edge acceptance also reports the command round trip, internal stages and viewer restoration separately. Its local HTTP CAS service is not production; the viewer polling interval is 500 ms.

## Initial baseline

Linux, Node 22.22.1, two logical Intel Xeon Platinum CPUs; ms. With 100 ms simulated latency per cloud API:

| Case | Calls | P50 | P95 |
|---|---:|---:|---:|
| Anonymous online | 0 | 0.1 | 0.7 |
| Local, settled | 0 | 0.2 | 0.7 |
| Local, native read | 0 | 0.9 | 1.2 |
| Source, warm | 1 | 103.6 | 105.1 |
| Source, settings cold | 2 | 205.0 | 207.0 |
| Cloud, warm | 1 | 104.0 | 106.4 |
| Cloud, settings cold only | 2 | 204.9 | 208.1 |
| Cloud, signing cold only | 2 | 205.3 | 213.7 |
| Cloud, both cold | 3 | 307.1 | 309.0 |

With no injected delay (one selected online record, warm settings):

| Records | Total P50 | Total P95 | Progress P50 | Storage read P50 |
|---:|---:|---:|---:|---:|
| 1 | 2.2 | 3.5 | 2 | 0.4 |
| 100 | 9.6 | 16.0 | 8 | 2.7 |
| 1000 | 65.5 | 106.4 | 52 | 22.5 |
| 5000 | 337.3 | 370.3 | 269 | 105.3 |

Storage read time overlaps the business stages. The warm source path performs 26 storage reads and four writes; the warm cloud path 31 reads and four writes. These are harness operation counts, not browser IPC latency. The selected-record pull hashes and sorts the entire catalog, including records not selected for the pull. A targeted index must retain duplicate key detection, account isolation and revision CAS.

## Follow-up priorities

1. Avoid hashing and sorting the entire library for a selected-record pull; reduce repeated storage reads and unnecessary status writes. Target complexity independent of library size for lookup, then assess persistence cost.
2. Refresh settings independently every 30 seconds, and send the fresh progress pull and optional signing request concurrently. Retain the independent protocols and fresh remote revision check on every enabled new reader; do not introduce a stale progress cache.
3. Narrow native cache invalidation to relevant reader lifecycle events, and overlap independent read-only work where safe. Never parallelize conflicting storage commits.
4. Collect production authenticated API and R2 data-plane timings separately with a dedicated test account, and actual browser measurements on user devices. Do not interpret synthetic 100 ms delays as a production network baseline.

See [Cloud progress](cloud-progress.md) for the resume consistency requirements.

## Indexed progress lookup (0.0.24)

The provider keeps an in-memory, account-scoped index of immutable record
identities and SHA-256 keys. It validates the latest catalog identity snapshot,
reuses hashes for unchanged URLs, excludes all records with colliding keys,
and selects requested IDs directly. Full refresh uses the same index and
lazily sorts eligible keys for rotating batches. Page values and revisions
are not cached by this index: each new cloud-enabled online reader still
pulls the authoritative remote revision and reads the current local page.
A worker restart or a different account builds a fresh index. The current
storage model still clones the whole catalog and requires an O(N) identity
check; only warm selected-entry lookup is indexed. No persistent schema or
server migration is needed.

Same 13-case harness, 30 samples per case, no injected API delay, comparison
with the 0.0.22 baseline above:

| Records | Before P50 | After P50 | Before P95 | After P95 | After progress P50 |
|---:|---:|---:|---:|---:|---:|
| 1 | 2.2 | 1.9 | 3.5 | 3.8 | 1 |
| 100 | 9.6 | 4.6 | 16.0 | 6.2 | 3 |
| 1000 | 65.5 | 28.4 | 106.4 | 34.2 | 14 |
| 5000 | 337.3 | 153.3 | 370.3 | 218.0 | 71 |

At 5000 records, storage reads alone take 107.2 ms P50, versus 105.3 ms in
the previous baseline. This is why the 20 ms end-to-end target is not yet
met. Further work should reduce full-array storage reads and writes before
claiming constant-time opens. Cold-index construction is outside these warm
measurements; the API count and revision reconciliation are unchanged.

## Independent record storage (0.0.26)

The persistent layout is now one `book:<id>` key per record, plus an
identity-only `bookIndex`. Both sync modes use the same local store.
The foreground pull reads only selected records; page changes persist only
changed record keys and the corresponding cloud CAS state. Background
native recovery, catalog views and backup operations can still enumerate
records. The old books array is not read or migrated: reinstall required.

First run of the same warm, zero-injected-delay harness, ms:

| Records | 0.0.24 P50 | 0.0.26 P50 | 0.0.26 P95 | Storage read P50 |
|---:|---:|---:|---:|---:|
| 1 | 1.9 | 2.0 | 2.8 | 0.4 |
| 100 | 4.6 | 2.0 | 4.4 | 0.6 |
| 1000 | 28.4 | 3.8 | 5.1 | 2.3 |
| 5000 | 153.3 | 11.7 | 21.4 | 9.1 |

The benchmark now asserts bounded full-record reads on the warm resume
path and records the number of record keys read/written. Index validation
and the remaining account-scoped cloud metadata are still size-dependent.
No production network or browser-render latency is included.


## Concurrent independent requests (0.0.27)

Settings use a persisted account-scoped snapshot, refreshed on a dedicated
30-second alarm. Automatic progress and catalog synchronization consume this
snapshot; the existing two-minute fallback alarm is unchanged. Foreground
reading never fetches settings, even if the cache is stale; without a valid
account-scoped snapshot it opens locally and schedules a background refresh.
Every new cloud-backed reader obtains a fresh signed URL concurrently with
the fresh progress pull. No aggregate API or D1 migration is introduced.

First harness run (100 ms injected per request; 30 measured samples):

| Case | Prior serial P50 | Concurrent P50 |
|---|---:|---:|
| Source, cached settings | 103.2 | 103.3 |
| Source, stale settings | 204.4 | 102.9 |
| Cloud, stale settings + new signature | 306.3 | 106.4 |

Each new cloud-backed reader performs exactly one pull and one signing
request, zero foreground settings requests. These are synthetic network
delays, not production browser/render latency. Stage timers overlap.
