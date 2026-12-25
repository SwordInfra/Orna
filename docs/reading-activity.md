# Reading Activity (#309)

## Local-first collection

Reading Activity requires a signed-in Orna account, on Free, Plus or Pro. Guests do not see the activity navigation and do not collect new global summaries; their record progress and reading-status evidence continue locally. Only explicitly saved PDFs and webpages accrue time, using the idle-aware foreground alarm. Consecutive samples must match account epoch, tab and record, and be 2–35 seconds apart; longer gaps establish a new baseline. These identifiers are temporary session evidence only. Existing cumulative duration is not assigned to fabricated dates. The foreground estimate is not proof of attention.

For Orna Reader, the worker checks the active tab with a live message.
Only a focused, visible top-level Reader that has painted the current page
can respond. It supplies its account epoch, record ID, creation time, tab
ID and an opaque foreground period. A reload, blur or visibility change
breaks the period even between samples. Authorization, download, password
prompts and failed opens contribute no time. The first qualifying sample
establishes the baseline. Reader stops adding local reading-status evidence
once it reaches 30 seconds or leaves unread status. An explicit reset starts
a fresh evidence window. Only the account totals keep growing.

## Incremental materialization

Account-owned `readingSummary:<period>` metadata stores only `seconds` and `activeDays` per day, ISO week, month, year and ALL. Each tick incrementally updates its affected summaries in the same serialized library mutation as existing reading-status evidence. First nonzero activity on a date increments the active-day count once in each containing period. A tick crossing local midnight updates both days. No device or document dimension, open count, recent-record list, or per-document history is stored. Deleting a record does not erase global activity; resetting a record's reading status does not change activity already accrued. Existing record duration remains internal evidence for the 30-second reading-status threshold, no longer a displayed statistic. Legacy open count values are ignored (no migration).

## Bounded dashboard reads

The page fetches the selected period and ALL rows, up to 366 current-year day rows and 12 monthly trend rows (or up to seven additional daily rows for a cross-year ISO week). No historical record reads or summation of historical events. Metrics: selected time, active days, average per active day, cumulative time. The annual calendar remains visible across period changes; weeks start Monday. Dates are attributed in the local timezone at collection and never reassigned.

## Cloud synchronization

Every signed-in account automatically uploads durable idempotent daily deltas and pulls account-level materialized aggregates from the existing authenticated service, independently of subscription and Cloud Sync settings. PDF storage provider is independent. The four D1 summary fields are (user_id, period, read_seconds, active_days). A separate receipt contains only (user_id, mutation_id); retries reuse the same durable batch ID and date deltas.

On the first cloud-capable local write or sync, existing date summaries are seeded once into the outbox without scanning records. Local summaries and pending daily contributions persist in one serialized mutation. The worker batches at most 31 dates and limits each sync pass to four batches. Automatic sync is throttled to five minutes after successful sync, using the existing periodic/startup/online lifecycle. Cloud UI reads only the cached server aggregate per period, with new local samples incrementally applied; it never waits for network. Authoritative snapshots replace the optimistic cache only after the outbox is acknowledged. While the initial pull is pending or the account is offline before its first sync, the UI shows device-local activity.

An uncertain request survives a worker restart or lost acknowledgement. Until acknowledgement the device holds local time intervals without document identifiers. The service receives daily totals only.

## Clear all reading data

Console confirmation applies to the signed-in account across devices, including when library sync is off. It preserves the Cloud Sync setting and original PDF files. A device learns the cutoff and version from authenticated settings on its next refresh. Historical cloud-only clears never trigger local deletion.

The worker commits the version alongside membership, categories, progress baselines and summaries. It retains books enrolled after the cutoff, later category changes, later deletion intents and the portion of unacknowledged reading time after the cutoff. Timestamps use the device clock. Legacy aggregates without timing evidence cannot be split and are discarded. Observing a page of an old book does not enroll it again.

While clearing, writes wait. When the clear completes, sync uses the applied version in X-Orna-Reset-Version. A stale write receives HTTP 409 and the extension refreshes settings. Reading Activity resumes for signed-in accounts. Library sync follows the existing Cloud Sync setting and consent. The export includes daily totals and omits receipts.
