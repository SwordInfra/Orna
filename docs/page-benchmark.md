# Extension page performance benchmarks

Part of [#245](https://github.com/SwordInfra/Orna/issues/245) and [#241](https://github.com/SwordInfra/Orna/issues/241). Opt-in measurement, not a timing CI gate.

## Run

Use Node 22+, pinned repository Playwright and a quiet reference runner.

```sh
npm ci
npx playwright install --with-deps --no-shell chromium
# Quick smoke
BENCH_SAMPLES=1 BENCH_RECORDS=0,100 BENCH_PAGES=library-list,popup,account BENCH_CACHE=warm npm run benchmark:pages
# Large-library baseline, 30 measured samples per case
BENCH_RECORDS=0,100,1000,5000,10000,50000 BENCH_PAGES=library-list,library-grid,popup,popup-records BENCH_REGION=reference-runner npm run benchmark:pages
```

Defaults: 30 samples, 0/100/1000/5000/10000/50000 mixed synthetic web/PDF records, warm and cold-profile restart, and all supported cases. BENCH_PAGES accepts library-list, library-grid, popup, popup-records, settings-general, settings-appearance, settings-permissions, settings-cloud, settings-about, account, welcome, privacy, licenses, changelog. BENCH_TIMEOUT_MS defaults to 15000; BENCH_OUTPUT to artifacts/page-benchmark.json. BENCH_CHANNEL or BENCH_CHROMIUM selects the installed browser. A single sample is a smoke, not P95 evidence.

The real packaged MV3 extension runs in a disposable profile, using the actual account-scoped record store (guest by default). DNS is blocked. No real account, PDFs, cloud service, or production browser profile is used. Warm cases use a successful unmeasured priming visit and repeated measurements; cold cases restart the browser with the seeded profile, with the schema-readiness handshake outside the page measurement. This is not a cold service-worker activation benchmark. Popup is navigated as an extension tab rather than measuring the browser toolbar action.

## Metrics

JSON includes raw samples, chrome.storage.local bytes (excludes IndexedDB), P50/P95/max (nearest rank), failure counts, host/commit/browser, navigation-to-critical-content-ready, Settings/Popup records switch time, FCP, last observed LCP candidate, DOM/load/TTFB, resource count/waterfall and optional JS heap bytes. Static informational pages use visible heading readiness. Browser automation overhead is included in switch timings. A capacity or seed failure is reported rather than silently substituting an empty dataset; failed samples are excluded from percentiles but counted and cause nonzero exit. Browser failures are isolated before the next attempt. LCP is not field Core Web Vitals.

## Initial diagnosis and remaining acceptance

On 2026-12-13 preliminary real-browser tests of main f267fce (1.0.90) found My Records P50 526/481/1698ms at 0/100/1000 records, and three 5000-record timeouts at 5000ms. Popup P50 468/298/409/500ms at 0/100/1000/5000 respectively. See #241 for sample-count caveats. These measurements predate the repeatable harness and are not calibrated reference budgets.

Run the matrix on a quiet runner (30+ successful samples per primary condition) and retain reports. Extend with signed-in Free/Plus/Pro and isolated cloud-delay fixtures, true service-worker cold activation, toolbar Popup, trial onboarding, search/paging/resume/single-record update, storage read/write and IPC counters, cover/cache scenarios, peak memory and branded Edge/Chrome. Keep #245 open until these acceptance criteria are complete. Coordinate capacity with #244, incremental loading with #246 and timing/call-count regression gates with #254. Reader-specific benchmarks remain #273. No production behavior changes or version bump.

## Incremental library refresh (#246)

The page-local snapshot is scoped to the active account lease. Every refresh reads the authoritative identity index and metadata; storage events invalidate changed record IDs, not the entire collection. A rename/progress update from another page reads that record only, while cover/PDF-status-only events read no book payloads. Explicit command refreshes and initial navigation still perform a full read. Reads serialize and account changes discard the page.

Deterministic regression: `node --test test/record-store.test.mjs test/account-library-storage.test.mjs`.

| Records | Full list book payloads | Single-record event book payloads | Metadata-only event book payloads |
| ---: | ---: | ---: | ---: |
| 10000 | 10000 | 1 | 0 |

The 10k test verifies record count, ordering and fresh title. These are logical payload reads, not end-to-end latency or physical Chrome I/O. Initial opening still reads tracked records; compact search/pagination indexes, event coalescing, explicit command refresh cost and calibrated browser timings remain follow-up work for #246/#244/#245. No persisted schema change.

## Cold worker startup: avoid reading inactive account data (#246/#280)

On storage implementations that expose `getKeys()`, an already-versioned V1 schema validates only the root keys used by its existing validator. An already-committed account layout reads the marker and enumerates legacy root keys for interrupted cleanup without loading their values or account partitions. Unversioned data, migration journals and browsers without the capability keep the original full-snapshot path. All existing schema validation, migration recovery and scope checks remain.

Deterministic worker-startup regression with 10,000 scoped books split across guest/account A: the old committed startup performs two full-storage reads (20,000 scoped book payloads); the new startup performs zero full-storage reads and reads zero scoped book payloads before schema readiness. Key enumeration still scales with key count. Run:

```sh
node --test test/schema-startup.test.mjs test/data-schema.test.mjs test/account-library-storage.test.mjs test/record-store.test.mjs
```

This is logical startup work, not a measured elapsed-time or physical disk-I/O claim. The subsequent active-account library page still reads its tracked book payloads; page-sized hydration and compact searchable metadata indexes remain #246 follow-up work. Do not replace the identity index with a large frequently rewritten sort/progress index.

## Popup PDF enrollment

[Orna #280](https://github.com/SwordInfra/Orna/issues/280) covers popup startup. To isolate the time a user waits for **Add to bookshelf**, run the following from the repository root after installing dependencies and Chromium as above.

```sh
BENCH_RECORDS=100,1000,10000 BENCH_SAMPLES=5 BENCH_CACHE=warm,cold BENCH_TIMEOUT_MS=60000 \
  BENCH_OUTPUT=/tmp/orna-popup.json node scripts/benchmark-popup.mjs
```

Set `BENCH_CHROMIUM` to use a particular Chromium executable. To measure an older revision, copy only the benchmark script into that revision's scripts directory and use a separate output path. The harness builds the packaged MV3 extension with the test identity and starts a disposable guest profile. It prepares the library before restarting the browser. Warm samples discard a priming run. Cold samples reopen the prepared profile for each run. The browser uses a loopback PDF and blocks external DNS. In the popup document, the active-tab query points at the actual PDF tab. The background command resolves the real tab and writes the record to the guest library.

Times start at popup navigation or the corresponding click. Ready means the current PDF title and enabled button are present. The reply measures the enrollment command. Saved means the popup shows the committed state. The list measurement ends when that record has a visible row. Browser startup, profile preparation, opening the source PDF, subsequent cover painting and cloud transfer are outside these timings. This measures the popup document as an extension page. The native toolbar popup has separate coverage in `test/browser-covers.mjs`.

### Local comparison with 1,000 existing PDFs

Linux, Node 22.22.1, Chromium 141.0.7390.37 and a separate Playwright 1.56.1 installation matching the available browser for both revisions. Project dependencies are unchanged. Five samples per case, milliseconds **P50 / P95**. With this small sample P95 is the slowest observation. Treat the timings as a local comparison only.

| Action | Warm 6057242 | Warm IndexedDB | Cold 6057242 | Cold IndexedDB |
| --- | ---: | ---: | ---: | ---: |
| Open to enabled Add | 901 / 1,060 | 430 / 549 | 1,180 / 1,254 | 671 / 739 |
| Click to background reply | 403 / 476 | 31 / 34 | 361 / 454 | 50 / 64 |
| Click to saved confirmation | 1,082 / 1,130 | 33 / 37 | 1,020 / 1,266 | 53 / 67 |
| Switch to first visible records | 871 / 1,158 | 107 / 126 | 940 / 1,095 | 171 / 201 |

On Add, hidden rows and cover lookups each fell from 1,000 to zero. Opening Records after saving built 10 rows initially, down from 1,001. Cover lookups measure calls to the cache helper. They do not count HTTP requests.

### Warm samples by library size

| Existing records | Click to saved, P50 / P95 (ms) | Switch to Records, P50 / P95 (ms) |
| ---: | ---: | ---: |
| 100 | 50 / 73 | 89 / 133 |
| 1,000 | 33 / 37 | 107 / 126 |
| 10,000 | 39 / 44 | 296 / 431 |

All three cases used IndexedDB and five samples each. Machine load varied between runs. The repeatable check is the storage operation count. The intermediate implementation at fdbc737 still read 10,000 entries and wrote 10,001, which occupied 927,899 bytes as UTF-8 JSON in this synthetic profile. The final enrollment transaction uses address lookup, writes one new record, and updates local metadata. Tests reject full scans on this path and verify that duplicate enrollment writes no record.

These measurements exclude the one-time migration. Records still reads the tracked library for sorting and filtering. Independent background cover recovery and native progress work can also touch the full library. Popup readiness exceeded the proposed 200 ms P50 and 400 ms P95 goals. Signed-in plan comparisons, account startup and the larger reference matrix remain under #280, #245 and #246.


## Indexed library pages

For #245 and #246, run the same version of `scripts/page-benchmark.mjs` in the
baseline checkout and candidate. Use separate JSON outputs. The packaged
extension starts with a disposable offline account. All records are synthetic.
The harness disables onboarding and seeds one third PDF and two thirds web
records. Each fourth record is finished. Offline web fallbacks and settled PDF
errors separate page work from automatic thumbnail recovery.

```sh
BENCH_ACCOUNT=1 BENCH_RECORDS=1000,10000,50000 BENCH_SAMPLES=5 \
BENCH_PAGES=library-list,library-grid,activity BENCH_CACHE=warm,cold \
BENCH_TIMEOUT_MS=30000 BENCH_OUTPUT=/tmp/library-pages.json npm run benchmark:pages
```

The primary milestone is a visible first row, card or recent book. For lists of
20 or more records the same visit also measures the following operations.

- Page 2 until its expected first item appears.
- Finished filter until the newest finished book appears.
- A separate lease toggles that book's title. Timing includes the transaction,
  notification and visible title refresh.
- Search within finished books until only the exact fixture URL match remains.

Set `BENCH_MISSING_COVERS=1` to test startup with no thumbnail states. This
case can produce a large amount of permission and recovery work on old builds.
Keep its results separate from the settled matrix.

Use `BENCH_TRACE=1` for a separate diagnostic pass. It serializes IndexedDB
results and write payloads to estimate logical UTF-8 JSON bytes, counts record
rows (including repeat reads), page runtime messages and fetch/XHR resources,
and samples renderer JS heap once per animation frame. The initial snapshot is
taken before list interactions. These figures exclude worker internals, native
memory and physical disk I/O. The optional resume measurement ends when the
worker acknowledges opening the saved PDF in a tab, before network loading or
PDF rendering. Instrumentation adds overhead, so keep it out of latency runs.

The comparison in the pull request uses Linux, Node 22.22.1 and Chrome for
Testing 159.0.8154.6. Five samples per condition make P95 the slowest sample.
The 1.0.112 baseline at c61b73d had the following list medians in milliseconds.

| Records | Warm open | Cold open | Warm page 2 | Warm filter | Warm title change | Warm search |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 446 | 732 | 41 | 40 | 84 | 18 |
| 10,000 | 610 | 1,604 | 38 | 42 | 346 | 20 |
| 50,000 | 2,078 | 6,973 | 48 | 39 | 1,680 | 28 |

## Substring search

Use the harness from this branch on both builds and record separate outputs.
The list visit first opens page two, selects Finished and applies a title
change through a different lease. It then searches for a single URL fragment
(`doc-0.pdf`) and replaces it with `example.invalid`, which matches the entire
finished subset. The expected row for the second query is absent from the
first result. Both measurements include the wait for rendered results.
The scale of the finished subset is one quarter of the original library.
These timings exclude seeding and the one-time IndexedDB upgrade.

```sh
BENCH_ACCOUNT=1 BENCH_RECORDS=10000,50000 BENCH_SAMPLES=10 \
BENCH_PAGES=library-list BENCH_CACHE=warm BENCH_TIMEOUT_MS=30000 \
BENCH_OUTPUT=/tmp/records-search.json npm run benchmark:pages
```

Compare `searchMs` and `broadMs` with `readyMs` and `updateMs`. Keep initial
load, single-record changes and storage overhead in scope when evaluating a
search improvement. For ten samples the reported P95 is the slowest sample.
See the PR for measurements on the Linux runner.

## Production console navigation

Use the manual **Production console timings** workflow on main with the
dedicated acceptance account. The inputs are Worker version UUIDs from the
same active deployment on swordlab.dev. Keep the candidate at 100% and the
baseline at 0% during the comparison. Confirm the default deployment before
and after the run. The workflow cannot deploy or roll back Workers.

Compare the version before SwordInfra/swordlab-website#333 with a version
including it. A site-copy module preload on each HTML page distinguishes
the two builds. Stop if the expected marker is missing or the origin
ignores an override. This check is specific to this baseline pair.

One sign-in is shared in memory. Both versions use isolated contexts.
The six routes are measured five times each in fresh contexts and five
times through the real sidebar in primed contexts. Round zero primes the
sidebar contexts. Each pair alternates version order. The job measures
navigation to visible controls with successful page-specific GETs. Sidebar
time includes the click-to-navigation interval. Resource and paint times
are relative to navigation start. After timing readiness, wait 250 ms and check that a session response
arrived, allowing up to five more seconds for it. Other background
requests may still be pending. Pause for 65 seconds every 36 visits to
respect the session endpoint inactivity window. Stop on a session 429. Compare per-page medians and retain failed
attempts. Five samples are insufficient to characterize tail latency.

The runner logs only fixed operation names, timing, counts and statuses.
No settings are changed. It never clicks commerce, data or device actions
and signs out in a finally block. Keep the environment restricted to main.
