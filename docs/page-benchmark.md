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

Defaults: 30 samples, 0/100/1000/5000/10000/50000 mixed synthetic web/PDF records, warm and cold-profile restart, and all supported cases. BENCH_PAGES accepts library-list, library-grid, popup, popup-records, add, settings-general, settings-appearance, settings-permissions, settings-cloud, settings-about, account, welcome, privacy, licenses, changelog. BENCH_TIMEOUT_MS defaults to 15000; BENCH_OUTPUT to artifacts/page-benchmark.json. BENCH_CHANNEL or BENCH_CHROMIUM selects the installed browser. A single sample is a smoke, not P95 evidence.

The real packaged MV3 extension runs in a disposable profile, using the actual guest-scoped record store. DNS is blocked. No real account, PDFs, cloud service, or production browser profile is used. Warm cases use a successful unmeasured priming visit and repeated measurements; cold cases restart the browser with the seeded profile, with the schema-readiness handshake outside the page measurement. This is not a cold service-worker activation benchmark. Popup is navigated as an extension tab rather than measuring the browser toolbar action.

## Metrics

JSON includes raw samples, record storage bytes, P50/P95/max (nearest rank), failure counts, host/commit/browser, navigation-to-critical-content-ready, Add/Settings/Popup records switch time, FCP, last observed LCP candidate, DOM/load/TTFB, resource count/waterfall and optional JS heap bytes. Static informational pages use visible heading readiness. Browser automation overhead is included in switch timings. A capacity or seed failure is reported rather than silently substituting an empty dataset; failed samples are excluded from percentiles but counted and cause nonzero exit. Browser failures are isolated before the next attempt. LCP is not field Core Web Vitals.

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
