# Orna Cloud library synchronization

Implementation of [#66](https://github.com/SwordInfra/Orna/issues/66), part of
[#64](https://github.com/SwordInfra/Orna/issues/64). Backend contract:
[SwordLab library API](https://github.com/SwordInfra/swordlab-website/blob/main/docs/orna-library.md).

Orna Cloud now syncs the reading catalog as well as online PDF page progress.
If the account already consented, a fresh device can restore the catalog
without pre-enrolling any URLs. Local-only mode remains independent.

## Data and consent

The first full catalog sync requires a one-time account-wide confirmation:
saved online PDF/web URLs, titles, category IDs/names, reading status,
creation time and local PDF descriptors (UUID and optional content hash) are
stored as plain metadata in SwordLab D1 over HTTPS. No additional key,
application-layer encryption is used. Library synchronization includes PDF total page counts and thumbnails, but does not upload PDF bytes, webpage covers, native database or browsing history. Local PDF source paths are saved as private catalog metadata. Optional [PDF storage](online-pdf-storage.md) is separate. The record list and Settings
expose the consent action. Progress-only synchronization continues until the
user confirms. Already-consented accounts are restored automatically.

Local PDFs restore their original file URL. If the path is not accessible on the current device, a cloud archive can be opened when available. Legacy records with no source path and no cloud archive cannot be opened until a device with the original source path syncs them. When Sync local PDFs is enabled and the archive is confirmed, they retain the local PDF type, show a cloud-storage indicator and can open directly from the private cloud copy at the synced page. The canonical cloud source URL is preserved independently of existing device paths.
Reading-duration/open-count statistics and webpage covers remain local.

## Protocol

`cloud-library.mjs` is invoked in the serialized background queue before the
existing independent `progress/pull` and `progress/push` operations. It uses
the authenticated account ID and canonical record identity to compute the
backend library key. It tracks the account, sequence cursor, confirmed
revisions/payloads, explicit deletion intents and in-flight mutation IDs in
`ornaCloudLibraryV1`. Category UUID migration preserves local assignments.
Each local mutation records UTC Unix milliseconds independently for title,
category assignment, reading status and category name, persisted in the
same storage commit as the changed value. The server carries these times
in `field_times` (website migration 0019) alongside existing CAS revisions.
The later operation wins each field independently; equal timestamps retain
the committed remote value. A later change back to the original value is
still a change. On unknown historical timestamps the previous baseline
policy applies: independent local edits survive, concurrent edits to the
same field use the confirmed remote value. Downloads do not manufacture
operation timestamps, and unrelated metadata or reading-statistic updates
do not change field times. An effective automatic reading-status transition
is timestamped like an explicit edit. Imported historical records remain
untimed. No clock calibration is performed.
Pull pages
are committed together with their cursor; a push response never advances the
pull cursor. A fresh or locally cleared catalog pulls/restores instead of
creating tombstones. Explicit deletes persist their UTC operation time in the
same storage commit as local removal. For a confirmed same-account catalog,
timed tombstones rebase across concurrent metadata edits and survive a lost
response, expired credential or worker restart. A later delete advances the
deletion fence; stale records, equal-time enrollments and ordinary edits
cannot resurrect it. An explicit later enrollment of the same canonical URL
can restore the record. Local PDFs and categories retain their unique IDs
and a new enrollment normally receives a new identity. A delayed delete
cannot remove a strictly later enrollment. Legacy untimed tombstones retain
their existing revision-based behavior. Deleting a local-only record does not
create a cloud tombstone without a cloud counterpart.
Retries preserve mutation identity; ambiguous responses reconcile by pulling.
A later edit after an ambiguous push is not silently lost. Existing online
PDF local IDs, native page state and linked local paths survive remote
metadata updates.

Off pauses the same provider without losing pending mutations, deletion
intents or confirmed revisions. Explicit same-account changes made while
paused are reconciled when Orna Cloud is re-enabled, provided the catalog
was previously consented. Off never contacts library endpoints; a never
consented local library does not journal cloud deletes. Unrelated settings
revisions do not discard pending work. Different provider transitions do
not reuse another provider's pending operations. Guest and each authenticated account use separate local libraries; no
account attachment or cross-account data transfer occurs. Account
credentials are rechecked before requests and storage commits.

Full catalog pulls happen on login, startup, installation/update, periodic
alarm, record list refresh, explicit changes (coalesced), reconnect and Sync
now. Remote pages are pulled after restoring the catalog. The record list
renders storage changes without reopening PDFs. A local read-only native
snapshot still supplies new page observations and Off-mode progress.
Cloud progress CAS and its native restore guards are unchanged.

Each request has a bounded batch of 20. The backend limits accounts to 5,000
catalog rows including tombstones. Browser-local storage has its own quota;
a failed write or interrupted sync is reported and retried, not represented
as successful deletion. Local backups keep the existing v4 format unless
a cloud local PDF identity is present, in which case v5 preserves unlinked
descriptors and local identity. Imports still accept earlier versions.

## Verification

Unit and mocked background tests cover empty-device restore (including more
than one page of results), consent, metadata edits, category and record
deletion, offline/lost-response retries, conflict handling, account and
mode isolation, local PDF source path restoration, backup/source restore and post-restore
page pull. Independent-host production acceptance remains tracked by #64.

PDF metadata is returned alongside catalog rows. Page counts are available before the cover is downloaded or PDF bytes are read. Private R2 JPEGs are cached in local IndexedDB; missing metadata is filled from existing authorized local caches or newly rendered PDFs. Metadata synchronization is independent of the full PDF archive opt-ins.

Cloud PDF thumbnails with a known cover ID restore directly from the authenticated R2-backed cover endpoint, independently and concurrently with PDF rendering. The local JPEG cache wins; a missing cache displays downloading (or a download retry), never a generation prompt or source-PDF permission request. Only records without an available cloud thumbnail use the PDF renderer. Interrupted downloads retry after catalog sync.

The Linux Edge Cloud acceptance workflow exercises real independent Edge
profiles using the local contract fixture, including same-account catalog
union, canonical deduplication, category and local PDF metadata, concurrent
remote edits versus offline deletes, and automatic tombstone convergence.
Native online and eligible local PDF progress is observed through the real
reader. The online test shuts down and restarts Edge with expired credentials
and no open PDF, then waits for production background alarms without manual
sync. The fixture simulates unavailable API/PDF endpoints and token rotation;
it does not demonstrate independent physical hosts or production R2 transfer.

### Expired cloud datasets

A server can return an optional account-scoped `dataset_epoch` UUID in its
settings response after a retained dataset expires and the account explicitly
starts a new cloud library. The extension carries that observed epoch in
`X-Orna-Dataset-Epoch` on catalog, progress, PDF archive and metadata requests.
The first dataset and older servers omit the field/header. An ordinary Off/On
pause never changes the epoch.

A changed epoch resets cloud-only cursor, CAS, pending mutations, tombstones
and PDF status baselines. Existing account-owned device records and source
files remain intact and are eligible for enrollment under the new catalog's
consent. A cached remote record missing from the actual device library must not
be recreated from the retired baseline. In-flight requests and asynchronous
PDF/cover work remain scoped to their original epoch. This protocol support
must ship before the website allows a new dataset to be opened.
