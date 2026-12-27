# Reading Activity (#309)

## Local-first collection

Reading Activity requires a signed-in Orna account, on Free, Plus or Pro. Guests do not see the activity navigation and do not collect new global summaries; their record progress and reading-status evidence continue locally. Only explicitly saved PDFs and webpages accrue time, using the idle-aware foreground alarm. Consecutive samples must match account epoch, tab and record, and be 2–35 seconds apart; longer gaps establish a new baseline. These identifiers are temporary session evidence only. Existing cumulative duration is not assigned to fabricated dates. The foreground estimate is not proof of attention.

For Orna Reader, the worker checks the active tab with a live message.
Only a focused, visible PDF reader that has painted the current page
can respond. It supplies its account epoch, record ID, creation time, tab
ID and an opaque foreground period. A reload, blur or visibility change
breaks the period even between samples. Authorization, download, password
prompts and failed opens contribute no time. The first qualifying sample
establishes the baseline. Reader stops adding local reading-status evidence
once it reaches 30 seconds or leaves unread status. An explicit reset starts
a fresh evidence window. Only the account totals keep growing.

## Incremental materialization

Account-owned `readingSummary:<period>` metadata stores only `seconds` and `activeDays` per day, ISO week, month, year and ALL. Each tick incrementally updates its affected summaries in the same serialized library mutation as existing reading-status evidence. First nonzero activity on a date increments the active-day count once in each containing period. A tick crossing local midnight updates both days. No device or document dimension, open count, recent-record list, or per-document history is stored. Deleting a record does not erase global activity; resetting a record's reading status does not change activity already accrued. Existing record duration remains internal evidence for the 30-second reading-status threshold, no longer a displayed statistic. Legacy open count values are ignored (no migration).

## Library home and recent reading

Signed-in users open the full library on Reading Activity. Guests open My records. Direct links to My records and Settings still reach their targets.

**Recently read** selects up to four saved records from the active library, independently of the selected statistics period and record filters. Orna orders the list by the later of a confirmed foreground reading sample and an observed PDF page operation. Reading the same page updates the time without changing the saved page. Reader waits for the first page to paint and two consecutive foreground samples. An explicit page change can qualify sooner.

When library sync is enabled, the [catalog](cloud-library.md) carries the latest foreground reading time per saved record. The normal progress channel carries page operations. Two devices with the same synced records and times use the same ordering, including ties at the four-book cutoff. **View all** preserves this order and places unread items after the recent ones. Global reading duration and streaks remain separate.

A tab activation, metadata edit, or sync receipt does not advance reading time. Existing dated page operations still count after an upgrade. Older device-only open times cannot establish when someone read a book, so older items without a dated reading event appear again once read.

The first item offers **Continue reading**. The other covers open their records through the same action. An existing tab keeps its position. When opening a new PDF tab, Orna uses the saved page if available. **View all** opens My records.

**Bookshelves** sits between Recently read and Reading overview. It uses the active library snapshot, including saved items you have yet to open. The first four nonempty categories appear in library order. **View all** expands the remaining categories in place. The stack previews the first three books in reading order, with the most recent in front. Select a category to browse four books per page. Moving or removing records updates the counts, covers and current page. An empty library hides the section.

## Bounded dashboard reads

The overview defaults to the current month. The week starts on Monday. Time and active days come from the selected precomputed period. Book counts use the current library snapshot, so the dashboard needs no additional record query or per-document activity log.

- **Books read** counts saved records with Reading or Finished status and evidence of reading or completion during the selected period. A record counts once even if reopened.
- **Finished** counts records currently marked Finished with a completion time in the period. For a synced record without a local completion time, Orna uses the reading status change time.
- Removing a record or marking it Unread can change both counts. Reading time and active days remain intact.

The yearly calendar uses up to 366 daily summaries and splits into two halves on narrow screens. The trend covers the last 30 days, including days in the previous year when needed. Its daily average includes days with no reading. The page reads those dates, the selected period and the all-time summary from local storage. Switching the period leaves both date ranges unchanged. Each day uses the local date recorded at collection.

## Cloud synchronization

Every signed-in account automatically uploads durable idempotent daily deltas and pulls account-level materialized aggregates from the existing authenticated service, independently of subscription and Cloud Sync settings. PDF storage provider is independent. The four D1 summary fields are (user_id, period, read_seconds, active_days). A separate receipt contains only (user_id, mutation_id); retries reuse the same durable batch ID and date deltas.

On the first cloud-capable local write or sync, existing date summaries are seeded once into the outbox without scanning records. Local summaries and pending daily contributions persist in one serialized mutation. The worker batches at most 31 dates and limits each sync pass to four batches. Automatic sync is throttled to five minutes after successful sync, using the existing periodic/startup/online lifecycle. Cloud UI reads only the cached server aggregate per period, with new local samples incrementally applied; it never waits for network. Authoritative snapshots replace the optimistic cache only after the outbox is acknowledged. While the initial pull is pending or the account is offline before its first sync, the UI shows device-local activity.

An uncertain request survives a worker restart or lost acknowledgement. Until acknowledgement the device holds local time intervals without document identifiers. The service receives daily totals only.

## Clear all reading data

Console confirmation applies to the signed-in account across devices, including when library sync is off. It preserves the Cloud Sync setting and original PDF files. A device learns the cutoff and version from authenticated settings on its next refresh. Historical cloud-only clears never trigger local deletion.

The worker commits the version alongside membership, categories, progress baselines and summaries. It retains books enrolled after the cutoff, later category changes, later deletion intents and the portion of unacknowledged reading time after the cutoff. Timestamps use the device clock. Legacy aggregates without timing evidence cannot be split and are discarded. Observing a page of an old book does not enroll it again.

While clearing, writes wait. When the clear completes, sync uses the applied version in X-Orna-Reset-Version. A stale write receives HTTP 409 and the extension refreshes settings. Reading Activity resumes for signed-in accounts. Library sync follows the existing Cloud Sync setting and consent. The export includes daily totals and omits receipts.
