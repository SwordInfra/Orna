# Orna Cloud — progress synchronization

The first version synchronizes the current page of explicitly saved online PDFs
with identical normalized URLs, not library contents. Each device must already
have the record. Local PDFs and webpages are outside the synchronization scope.
Third-party cloud storage and native Chrome progress capture are separate work. No document or plaintext URL
leaves the browser via this service.

A signed-in user explicitly chooses a sync mode in the SwordLab Orna settings
page (https://swordlab.dev/console/orna/). Mode is an Orna product-specific preference for the signed-in user, not a separate
browser preference. The extension Settings dialog displays the current mode, refreshes when opened or focused, and links to the Orna product console for changes. Off is the default; Orna Cloud is the only implemented
provider. Google Drive and Evernote are future options. The extension reads
GET /api/orna/v1/settings using its existing bearer token at every cycle and
dispatches through a provider adapter registry. No setting or network error
may fall back to native cloud sync. The mode change resets the local revision
baseline so an initial pull reconciles remote progress. Switching accounts on
an associated installation requires explicit device attachment; sign-out pauses
sync. Off stops synchronization on all signed-in devices without deleting
cloud copies or local books. The server also rejects inactive-mode progress
requests (409), even for older clients. Existing local opt-ins require a new
Orna product selection to resume sync.
Cloud progress remains associated with the SwordLab account. Account deletion
cascades; contact SwordLab for deletion requests. No end-to-end encryption claim:
an account-scoped URL hash can be guessed for known URLs.

The background queue serializes progress synchronization with library writes.
Startup, network recovery (when the worker is awake), and a two-minute
fallback alarm reconcile up to 20 saved online PDFs per batch, rotating through
the library; Sync now processes the next batch. Adding an online PDF schedules
a targeted sync; Continue reading first reconciles the selected record (even
outside the current rotating batch), with a five-second cloud request deadline
and local fallback. An already open reader is focused without navigation.
Captured native page changes trigger a two-second debounce, then targeted
sync in batches of 20; closing a tab triggers a native snapshot and flush.
Edge native page capture still depends on the 30-second sampling alarm or
explicit refresh/close; Chromium exposes no direct native PDF page-change
event. The service worker can suspend, so the periodic alarm is retained as
a durable fallback; local progress remains in storage. Only changed page
numbers are pushed. Local PDFs and ordinary webpages remain local.
An initial match, newly observed revision or conflicting push uses the server's
confirmed page, not the maximum page or client clock. Subsequent navigation can
go forward or backward. Applying a different remote page sets the native
progress restore guard. Even an equal stored page needs this guard if a new
authoritative revision is observed and the native reader has not sampled that
page. A matching native baseline needs no additional guard; repeated pulls
preserve an existing pending or armed restore. This prevents a stale Edge
snapshot from undoing a cloud page. Local metadata and cloud revision
bookkeeping are committed together. On network failure local data remains
unchanged and later ticks retry. Offline changes can upload if the cloud
revision is unchanged; otherwise the confirmed remote page wins. A lost push
response is reconciled on the next pull without advancing the revision again.
The two-device regression suite (test/cloud-multi-device.test.mjs) uses
independent client stores and credentials against a shared CAS service model,
including delayed writes, lost responses, offline/reconnect, native restore
samples and account changes. Server D1 SQL/auth tests live in swordlab-website;
physical-device acceptance is still required.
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
server setting and authenticated identity. Sync now processes one bounded
batch, with a 15-second cloud request deadline; simultaneous manual requests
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
implements the cloud CAS contract. The production installer payload is built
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

### Browser restart acceptance

The independent-host workflow also checks graceful browser exit, SIGKILL of
the browser process group, and offline reading followed by browser restart.
It relaunches Edge in the same real profile, requires a different browser
PID, and verifies that the record identity, persisted page and (production
only) extension credential and device ID survive without reinjection.
The A/B production round trip now requires A's process to have exited while
the remote row is still at revision 1, then observes B's revision 2 before
restarting A. A must open the actual native viewer at page 3.

A loopback CONNECT proxy forwards TLS unchanged to the approved public PDF
and production service. During offline tests it rejects new connections
and destroys existing tunnels, while a separate Node API observer remains
online. B captures page 5 offline after syncing page 7 on an isolated test
PDF URL, restarts with the network still blocked, confirms that production
remains at page 7, and reconnects; production must then reach page 5 with
exactly one additional revision. The verifier requires all restart evidence.
No production app code or browser database is modified by these tests.
