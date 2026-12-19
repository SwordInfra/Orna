# Reading Activity (#309)

## Local-first collection

Guest, Free, Plus and Pro use the account-bound library without requiring a server account. Only explicitly saved PDFs and webpages accrue time, using the idle-aware foreground alarm. Consecutive samples must match account epoch, tab and record, and be 2–35 seconds apart; longer gaps establish a new baseline. These identifiers are temporary session evidence only. Existing cumulative duration is not assigned to fabricated dates. The foreground estimate is not proof of attention.

## Incremental materialization

Account-owned `readingSummary:<period>` metadata stores only `seconds` and `activeDays` per day, ISO week, month, year and ALL. Each tick incrementally updates its affected summaries in the same serialized library mutation as existing reading-status evidence. First nonzero activity on a date increments the active-day count once in each containing period. A tick crossing local midnight updates both days. No device or document dimension, open count, recent-record list, or per-document history is stored. Deleting a record does not erase global activity; resetting a record's reading status does not change activity already accrued. Existing record duration remains internal evidence for the 30-second reading-status threshold, no longer a displayed statistic. Legacy open count values are ignored (no migration).

## Bounded dashboard reads

The page fetches the selected period and ALL rows, up to 366 current-year day rows and 12 monthly trend rows (or up to seven additional daily rows for a cross-year ISO week). No historical record reads or summation of historical events. Metrics: selected time, active days, average per active day, cumulative time. The annual calendar remains visible across period changes; weeks start Monday. Dates are attributed in the local timezone at collection and never reassigned.

## Cloud work (release-blocking follow-up)

Plus/Pro with Cloud Sync enabled will upload durable idempotent daily deltas and pull authoritative account-level materialized aggregates. D1 summary key: (user_id, period), values: (read_seconds, active_days), no document or device dimension. Daily rows preserve late and offline contributions, including prior dates; update day/week/month/year/ALL atomically. Retry deduplication must be independent of permanent summary fields. Free/Guest remain local. No activity is uploaded in this PR. #309 tracks sync and export/clear acceptance before production release.
