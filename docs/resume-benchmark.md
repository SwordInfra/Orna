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
2. Combine settings, fresh progress and optional signed link into a single Resume API. Retain a fresh remote revision check on every enabled new reader; do not introduce a stale progress cache.
3. Narrow native cache invalidation to relevant reader lifecycle events, and overlap independent read-only work where safe. Never parallelize conflicting storage commits.
4. Collect production authenticated API and R2 data-plane timings separately with a dedicated test account, and actual browser measurements on user devices. Do not interpret synthetic 100 ms delays as a production network baseline.

See [Cloud progress](cloud-progress.md) for the resume consistency requirements.
