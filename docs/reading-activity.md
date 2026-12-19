# Reading Activity (#309)

## Local-first collection

Reading Activity requires a signed-in Orna account, on Free, Plus or Pro. Guests do not see the activity navigation and do not collect new global summaries; their record progress and reading-status evidence continue locally. Only explicitly saved PDFs and webpages accrue time, using the idle-aware foreground alarm. Consecutive samples must match account epoch, tab and record, and be 2–35 seconds apart; longer gaps establish a new baseline. These identifiers are temporary session evidence only. Existing cumulative duration is not assigned to fabricated dates. The foreground estimate is not proof of attention.

## Incremental materialization

Account-owned `readingSummary:<period>` metadata stores only `seconds` and `activeDays` per day, ISO week, month, year and ALL. Each tick incrementally updates its affected summaries in the same serialized library mutation as existing reading-status evidence. First nonzero activity on a date increments the active-day count once in each containing period. A tick crossing local midnight updates both days. No device or document dimension, open count, recent-record list, or per-document history is stored. Deleting a record does not erase global activity; resetting a record's reading status does not change activity already accrued. Existing record duration remains internal evidence for the 30-second reading-status threshold, no longer a displayed statistic. Legacy open count values are ignored (no migration).

## Bounded dashboard reads

The page fetches the selected period and ALL rows, up to 366 current-year day rows and 12 monthly trend rows (or up to seven additional daily rows for a cross-year ISO week). No historical record reads or summation of historical events. Metrics: selected time, active days, average per active day, cumulative time. The annual calendar remains visible across period changes; weeks start Monday. Dates are attributed in the local timezone at collection and never reassigned.

## Cloud synchronization

Every signed-in account automatically uploads durable idempotent daily deltas and pulls account-level materialized aggregates from the existing authenticated service, independently of subscription and Cloud Sync settings. PDF storage provider is independent. The four D1 summary fields are (user_id, period, read_seconds, active_days). A separate receipt contains only (user_id, mutation_id); retries reuse the same durable batch ID and date deltas.

On the first cloud-capable local write or sync, existing date summaries are seeded once into the outbox without scanning records. Local summaries and pending daily contributions persist in one serialized mutation. The worker batches at most 31 dates and limits each sync pass to four batches. Automatic sync is throttled to five minutes after successful sync, using the existing periodic/startup/online lifecycle. Cloud UI reads only the cached server aggregate per period, with new local samples incrementally applied; it never waits for network. Authoritative snapshots replace the optimistic cache only after the outbox is acknowledged. While the initial pull is pending or the account is offline before its first sync, the UI shows device-local activity.

An uncertain request survives a worker restart or lost acknowledgement. While clearing, reads and writes are fenced; after cloud clear, automatic activity sync resumes even if ordinary Cloud Sync is Off. Old in-flight IDs are fenced by the server reset version; local-only unsent deltas remain eligible for future sync, and acknowledged historical data is not replayed. Cloud data export contains per-day global time, not receipts. The two stores remain account-isolated on logout and account switching; no guest data is silently attached to another account.
