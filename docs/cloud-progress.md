# Orna Cloud — progress synchronization

The first version synchronizes the current page of explicitly saved online PDFs
with identical normalized URLs, not library contents. Each device must already
have the record. Saved local PDFs also synchronize pages after catalog consent using an account-scoped local UUID rather than a path. With the commercial settings contract, the explicit local_pdf_progress_sync permission is independent of Sync local PDFs (file archive opt-in). Legacy servers without this field retain the previous storage-toggle behavior. Webpages remain outside the progress scope.
Third-party cloud storage and native Chrome progress capture are separate work. No document or plaintext URL
leaves the browser via this service.

A signed-in user explicitly chooses a sync mode in the SwordLab Orna settings
page (https://swordlab.dev/console/orna/). Mode is an Orna product-specific preference for the signed-in user, not a separate
browser preference. The extension Settings dialog displays the current mode, refreshes when opened or focused, and links to the Orna product console for changes. Off is the default; Orna Cloud is the only implemented
provider. Google Drive and Evernote are future options. The extension reads
GET /api/orna/v1/settings using its existing bearer token at every cycle and
dispatches through a provider adapter registry. No setting or network error
may fall back to native cloud sync. Off pauses the same provider, preserving local revision baselines, pending
mutations and native restore guards. Re-enabling Orna Cloud reconciles
retained data with local reading operations; a different provider cannot
reuse these baselines. Switching accounts on
an associated installation requires explicit device attachment; sign-out pauses
sync. Off stops synchronization on all signed-in devices without deleting
cloud copies or local books. The server also rejects inactive-mode progress
requests (409), even for older clients. Existing local opt-ins require a new
Orna product selection to resume sync.
Cloud progress remains associated with the SwordLab account. Account deletion
cascades; contact SwordLab for deletion requests. No end-to-end encryption claim:
an account-scoped URL hash can be guessed for known URLs.

The background priority queue serializes progress synchronization with library writes. Continue reading is foreground work; it cancels in-flight cooperative background I/O and overtakes queued automatic refreshes, without interrupting durable mutations. Aborted requests preserve CAS and dirty pages for retry on the ordinary sync cycle.
Startup, network recovery (when the worker is awake), and a two-minute
fallback alarm, record-list refresh and Sync now reconcile all saved online PDFs
in requests of up to 20 records each. Adding an online PDF schedules
a targeted sync; Continue reading first reconciles the selected record (even
outside any other batch), using the last account-scoped settings snapshot. A separate 30-second alarm refreshes settings. When the effective cloud mode is enabled or the server-advertised entitlement limits/capabilities expand, it schedules one coalesced full reconciliation; unchanged settings do not scan the catalog. Explicit Sync now and account attachment refresh settings immediately. Startup/login refresh a missing snapshot; an invalidated server mode schedules a refresh. A stale snapshot never blocks opening; without a matching snapshot, open locally and schedule settings refresh. Every new online reader performs a fresh pull-only request bounded to 650 ms (1.5 s when no saved page exists) while Cloud Sync is enabled; pushes are deferred. A recently observed page is never treated as authoritative because another device may immediately change it, including moving backward. If the request times out, the last local page is used, and the background cycle retries without moving an open reader. An already open reader is focused without navigation.
Captured native page changes trigger a two-second debounce, then targeted
sync in batches of 20; closing a tab triggers a native snapshot and flush.
Edge native page capture still depends on the 30-second sampling alarm or
explicit refresh/close; Chromium exposes no direct native PDF page-change
event. The service worker can suspend, so the periodic alarm is retained as
a durable fallback; local progress remains in storage. Only new observed progress is pushed. Commercial Plus and Pro both synchronize local PDF page progress when Cloud Sync is enabled and catalog consent is present. Only Pro can archive local PDF bytes, and only when the user has explicitly enabled that preference. Ordinary webpages have no PDF page progress.

Each newly captured native page change stores its observation time as
`progress.operationAt` (Unix UTC milliseconds). The cloud wire field is
`operation_at`; server `updated_at` remains the receipt time. The existing
local `updatedAt` still tracks the local update revision. A pull preserves
the remote operation time, never fabricating a new reading action. Old rows
without an operation time use the existing revision-based policy.
For two timestamped operations, the later observed action wins, even if
it arrives at the server later or moves backward. The confirmed remote
operation wins an exact timestamp tie. CAS still prevents concurrent
writes against an obsolete revision; a newer local action survives a
conflict and retries against the confirmed revision on the next sync.
No clock calibration or timezone offset is applied. Observation time is
limited by native sampling cadence and assumes reasonably accurate device
clocks; it does not prove the exact instant of an unobserved page turn.

Applying a different remote page sets the native progress restore guard.
Equal-page restores retain the existing native baseline protections.
Local metadata and cloud revision bookkeeping are committed together.
Before sending, persist the exact CAS mutation ID, page, operation time,
device and base revision in account-scoped storage. Retry an uncommitted
mutation with the same identity across restarts. Acknowledging a lost
response does not overwrite later local reading. Pending operations are
retained across Off/On of the same provider, never transferred across
accounts or different providers.
Backend support requires swordlab-website #128 and D1 migration 0017.
Guest data remains separate. Cloud Sync mode lifecycle is tracked in #211.

The two-device regression suite (test/cloud-multi-device.test.mjs) uses
independent client stores and credentials against a shared CAS service model,
including delayed writes, lost responses, offline/reconnect, native restore
samples and account changes. Server D1 SQL/auth tests live in swordlab-website;
physical-device acceptance is still required.
A record list refresh pulls cloud pages even for unopened PDFs. Turning sync off
releases cloud restore guards (existing legacy local guards are preserved) so the next
read-only native sample becomes authoritative again.
The extension never opens or changes a reader tab as a side effect of sync.
Edge owns its internal Pdf/pdfSQLite database: Orna reads byte snapshots only,
never modifies the database or its journal/WAL, and restores pages through
normal reader navigation.

## Sync status and recovery

Settings displays the provider separately from the sync state. Status covers
not yet synced, syncing, last batch synced, offline, failed, disabled, signed
out, and device attachment. The last successful sync time means the last
successful nonempty batch (up to 20 records), not that every saved PDF is
up to date. An empty batch does not clear a previous failure or advance the
success timestamp. Automatic sync attempts publish the same safe status as
manual requests. The browser stores diagnostic state locally, scoped to a
one-way digest of the current login credential, so a worker restart retains
the last result without exposing another account's status. No URL, raw
credential, or exception message is displayed or uploaded by diagnostics.
The cached state is informational only: each sync still checks the current
server setting and authenticated identity. Sync now processes the entire library in bounded
batches, with a 15-second overall cloud request deadline; simultaneous manual requests
share one operation, and a request during an active automatic batch observes
that batch rather than starting a duplicate. Network failure preserves local
reading and the previous success time; later attempts can recover.

Protocol: authenticated POST /api/orna/v1/progress/pull and /push, SHA-256
base64url of UTF-8 JSON.stringify(["orna-progress-v1", userId, normalizedPdfUrl]).
The request includes no raw URL or client wall-clock timestamp. Updates use a
server revision CAS and a random mutation UUID. The server bounds requests and
account storage. A rejected stale revision is not automatically replayed over
a newer remote page. Deploy backend schema and API before enabling the feature
in released builds; verify real two-device restoration and offline behavior.

## Linux native Edge acceptance in GitHub Actions

The [Linux Edge Cloud acceptance workflow](../.github/workflows/linux-edge-cloud.yml)
runs on a GitHub-hosted Ubuntu runner with Microsoft Edge stable, two distinct
standard Linux home/profile directories and a shared local HTTP service that
implements the cloud CAS contract. An isolated browser test payload is built
and a disposable copy points only the sync API at that test service. Synthetic
credentials are test-only; the browser's native PDF UI writes its real database,
and the extension discovers and reads it normally. The test never writes
pdfSQLite or supplies fake page samples. It asserts actual viewer page numbers,
forward/reverse cross-profile restore, simulated API outage/retry, idle-device
protection, disable and request privacy. A JSON evidence artifact records the
browser/build versions, measured capture and resume durations and case results.
This is repeatable Linux browser acceptance, not two physical hosts, production
D1 verification, or macOS acceptance. Unit tests cover additional CAS races.

## Independent-host production release acceptance

The independent-host workflow is deliberately separate from the one-runner
regression. Its PR smoke job launches real Edge on two distinct GitHub-hosted
Ubuntu VMs and verifies different Linux kernel boot identities (hostnames may be identical); it tests
native capture only and must not be counted as production synchronization.

For production, create a dedicated verified SwordLab test account with
Orna Cloud enabled. Store its email and password as environment secrets
`ORNA_TEST_EMAIL` and `ORNA_TEST_PASSWORD` in the repository's
`orna-production-acceptance` environment. Restrict that environment to main
and preferably require approval. Run **Independent Linux hosts acceptance**
manually on main. PR jobs never receive these secrets. The workflow does not
require a D1 admin token and does not change production auth or schema.

The two concurrent jobs each use a fresh browser/profile and independently
authenticate via the normal web sign-in and extension PKCE exchange.
Only the disposable payload pre-grants the SwordLab optional host permission;
all application JS and production URLs are unchanged. Each run uses a
distinct URL of a public PDF with a run-specific query parameter.
A navigates to page 7 in the real viewer and uploads native progress;
B observes that committed row through the production API, enrolls the same
PDF, restores page 7, reads back to page 3 and uploads it. A then restores
page 3. The verifier asserts distinct Linux boot and installation identities,
same test account and matching production revision evidence. No profile,
credential or backup is copied between runners; artifacts contain only test
evidence. Test sessions are revoked after execution. Progress remains in the
dedicated account (one row per run; maintain its quota separately).

Production acceptance is not complete unless both production jobs and the
cross-host verifier pass. Smoke/contract tests are not substitutes.

## Full library synchronization

The separate [library synchronization design](cloud-library.md) restores the
catalog before syncing online PDF pages. This progress protocol itself remains
unchanged and does not carry original URLs, titles or local paths.

## Source and cloud reader handoff
The normalized original URL remains the logical progress identity. Switching to/from R2, renewing a signed URL or renaming a cloud object changes the Edge native key, not the logical record. Before opening the target with the canonical page fragment, Orna persists a target-specific restore guard; initialization at page one cannot overwrite a later page before restoration is confirmed or a subsequent different page is observed. Native capture continues after confirmation, including backward navigation to page one. If Edge never persists a restored page and the first observed row is page one, initialization and an intentional jump to page one are indistinguishable; the saved page is retained conservatively until a different page is observed. No native database writes are performed.

## Continue reading latency
A live reader is focused first. A newly opened online reader always pulls its current server revision while Cloud Sync is enabled, even if it was synchronized seconds ago. Settings are refreshed independently of reading. A new cloud-backed reader requests a fresh signed R2 URL concurrently with the progress pull; no Resume API or wire protocol change is needed. Opening an online PDF enters the cloud path only with a valid, unexpired account credential. Local files and signed-out opens skip both cloud configuration and PDF storage state. Native captures with a saved page are reused while their reader lifecycle remains settled, rather than expiring after two seconds. Tab close, URL navigation, account changes and source changes invalidate the in-memory snapshot; a failed capture, a missing page or a service-worker restart also requires a fresh bounded pre-open capture. Unknown tab events are conservatively treated as invalidations. The pre-open native read has a 250 ms cooperative deadline, while normal background sampling retains its original timeout. The pre-open sample is reused for restoration instead of reading SQLite twice again after a pull. Signing has a three-second deadline and falls back to the source URL on failure. The two independent I/O budgets overlap, not add. A pull timeout retains the local page; a rejected account or inactive mode discards the signed URL and triggers settings refresh. Durable progress and settings mutations remain serialized. No signature or URL is logged or exported. The service-worker console emits [Orna] Continue reading stage timings (queueMs, nativeMs, progressMs, signingMs, totalMs) without book identifiers. The timings end at tab creation, not PDF rendering. These deadlines are cooperative I/O budgets, not hard guarantees on browser scheduling or other durable mutations.

For repeatable stage measurements and the 0.0.22 baseline, see [Continue reading performance benchmark](resume-benchmark.md).

### Persistent device authentication

Orna uses the v2 account exchange and a durable device identity. Access
credentials expire, but the device session does not expire merely from
inactivity, browser restart or network loss. The background account client
serializes renewal and persists the complete rotation proposal before sending.
Exact replay recovers a lost response; a confirmed revoked grant requires
reauthorization. Existing live legacy credentials are upgraded by the settings
maintenance alarm; a legacy credential that already expired before upgrade
requires one interactive authorization.

All authenticated cloud requests share the background credential manager.
A 401 on a persistent session may trigger a single renewal and retry; network
failure leaves local identity and progress intact. The local session scope
is stable across token rotations, including the legacy upgrade, so cached
settings, PDF storage state and observed revisions are not reset. The 30-second
maintenance alarm and connectivity recovery resume network activity without
requiring the account page. Explicit sign-out clears active credentials locally
and durably queues remote revocation when offline. Account-owned local data
isolation is tracked separately in #204 and lossless reconciliation in #203;
do not publish this authentication change alone.

### Entitlement transitions

The existing settings response exposes effective record and storage limits (null record limit means unlimited). The account-scoped snapshot detects expansions independently of the preference CAS timestamp, including paid upgrades, trials, and admin grants. No new polling endpoint or connection is required. Off stays Off; archive preferences, file access, library consent and the server-authoritative access and dataset gates remain unchanged. On capacity expansion, only PDF storage quota errors are rearmed, including exhausted retries; other errors keep their backoff. The existing upload pipeline checks for stored bytes first. After interruption, the persisted snapshot and periodic reconciliation provide fallback recovery.

The cross-repository contract test (`ORNA_WEBSITE_DIR=/path/to/swordlab-website node test/cross-repo-entitlement-sync.mjs`) runs the extension domain controller against a real Worker, disposable D1 and R2 bindings, without UI automation or live payments. It verifies Free→Plus→Pro, historical records/categories/page progress/covers, local-file gating, a real quota rejection with exhausted retry state, restart, unchanged preference revision and byte integrity.
