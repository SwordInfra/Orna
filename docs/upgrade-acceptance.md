# Browser upgrade retention acceptance (#87)

The Linux acceptance workflow installs the current build in fresh Microsoft
Edge and Google Chrome profiles. Both jobs must pass. The disposable unpacked
extension uses a test public key. The harness increments the patch number in
that copy's manifest and fixture marker and calls `chrome.runtime.reload()`.
It checks the browser registry for an enabled extension with the original ID
and the expected version, then confirms the version in the running extension.
The repository version and signed packages are unchanged.

Each job starts signed out, saves a local PDF, an online PDF and a webpage,
assigns a category and distinct reading statuses, and opens the local PDF in
Orna Reader. It navigates to page 7 and waits for the 12-page document's
metadata and cover. The checks compare record IDs, URLs, titles, statuses,
category, page, page count, cover SHA-256, extension ID, file access and all
granted permissions across reload and browser restart. Reopening the local
record must display page 7 at the original file URL with progress intact.

These jobs use no production credentials. Reports are workflow artifacts.
The separate CRX acceptance workflow covers signed browser-managed updates.

## Authenticated Cloud Sync upgrade (production)

The protected independent-host workflow's `cloud_upgrade` scenario uses
the same update procedure. The sender saves a unique synthetic local PDF,
assigns a category and reads page 7. Both hosts must preserve the original
account credential (verified without exporting it), extension and device
identity, record, category, status, server settings, page, cloud revision,
PDF object identity and digest, cover identity and digest, and total pages
through reload and restart. The receiver waits for the sender's ready record,
then updates and restarts before opening the archived PDF and publishing
page 3 and a rename back to the sender. Execute both directions on the same
candidate commit before merging. The checks compare the stored objects.
They do not count transient network requests.

## Shared production test account settings

Every dispatched production scenario explicitly declares its complete settings
policy. A single protected preparation job authenticates using the dedicated
acceptance account and sets the policy through the versioned Settings API.
Both browser runners independently read and verify that policy and its revision
before and after acceptance. The final verifier requires the same revision.
Production workflows sharing this account are serialized. PR smoke tests
never use the account. No scenario restores the previous settings.

| Scenario | Mode | Sync local PDF | Store online PDF | Online preference |
| --- | --- | --- | --- | --- |
| progress | Cloud | Off | Off | source |
| library_storage | Cloud | Off | On | cloud |
| local_pdf_storage | Cloud | On | Off | source |
| cloud_upgrade | Cloud | On | On | cloud |
| off_upgrade | Off | Off | Off | source |

Production authorization uses the repository's pinned `ORNA_CRX_PUBLIC_KEY`
and `ORNA_CRX_EXTENSION_ID`. The preparation job checks their correspondence,
and both disposable browser payloads use that public manifest key throughout
the test. No production private key is used. This validates Cloud APIs under
the approved client ID. PR smoke and isolated upgrade fixtures retain their
separate test identity. Isolated backend fixtures
explicitly configure their own test-only ID.

The same protected environment and existing `ORNA_TEST_EMAIL` /
`ORNA_TEST_PASSWORD` secrets are used for all scenarios. Cloud-to-Off requires
the API's explicit disable confirmation and preserves existing cloud data.
Never use a real user's account. If already Off with the correct
policy, verify without writing; if Off has stale preferences, normalize through
a Cloud-to-Off transition before either browser starts.

## Signed-in Cloud Sync Off (production)

Dispatch `production-cross-runner.yml` with scenario `off_upgrade` and
pair `mixed` on the candidate PR branch. The preparation job sets Off mode.

Both real browsers enroll distinct device-local fixtures and verify
the original login, unchanged Off configuration, no local archive status
entries, stable extension ID, record/category/status, page, cover and
permissions through the fixture update, extension reload and browser restart.
The final verifier checks both independent host reports and disjoint fixture
URLs. Signed CRX browser-managed upgrade transport is covered separately by the CRX acceptance workflow.

## Production cloud metadata export

After Website #200 is deployed and its additive D1 migration is confirmed,
run the **Production cloud metadata export** workflow from reviewed `main`:

```sh
gh workflow run production-cloud-export.yml --ref main
```

This main-only manual workflow shares the existing protected
`orna-production-acceptance` environment and concurrency group. It signs in
with the dedicated acceptance account, opens the production Console Data
Management page, confirms the password and downloads the actual JSON using
Chromium. The validator accepts an empty library and verifies the versioned
metadata-only schema, rejecting unexpected fields (including PDF/cover bytes,
credentials and device IDs). No sync settings, catalog entries, subscription
or membership are changed. Only aggregate counts and pass/fail are logged;
the temporary download and browser session are removed. No artifacts or
screenshots are uploaded. This does not replace the isolated backend tests
for concurrent mutation, retained Free data and cross-account isolation.
Confirm this acceptance before releasing the removal of local backup/import
(Orna #263).


## Production synthetic cloud clear

After the account-clear Worker is deployed and migration 0052 is verified, the
**Production synthetic cloud clear** workflow can exercise the actual
Console password-confirmed clearing operation. Use reviewed main only:

```sh
gh workflow run production-cloud-clear.yml --ref main -f confirm=true
```

The explicit confirmation authorizes deletion **only** of recognised CI
fixtures in the dedicated acceptance account. The protected environment and
shared concurrency group are the same as for production export. No PR jobs
receive credentials. Before issuing a clear request, the workflow verifies
the signed-in email, zero active extension sessions, no pending clear or
upload, and a nonempty metadata export containing exclusively known
test fixture titles and source URL namespaces. Every exported progress
row must correspond to a known fixture, or to one of the two independently
verified historical progress-only CI runs (47053567144 and 46799839769,
attempt 1). Their keys are recomputed for the authenticated account using
the exact CI source URLs; arbitrary orphan progress is still rejected.
The export and status counts must
match exactly, including no hidden tombstones, and the observed reset and
settings versions must remain unchanged. Any unrecognised record or
inventory mismatch stops the run without authorizing a clear. Do not
weaken these checks to clear real data. If the inventory is empty, first
populate it through an existing production synthetic sync scenario.

The workflow then uses Chromium to confirm the password in the actual
Console and verifies success, zero remaining catalog/progress/uploads,
a second real metadata download with no rows, unchanged account and
subscription, and an unchanged Cloud Sync setting. No record content, credentials or
screenshots are uploaded or logged. This is logical clearing acceptance;
physical R2 reclamation and interruption/retry are covered by the
Website isolated integration tests. The account must be dedicated to this workflow.
The operation also clears account data on offline installations when they
reconnect. Never use a personal account or a shared test account.
