# Browser upgrade retention acceptance (#87)

The Linux acceptance workflow runs independently on real Microsoft Edge and
Google Chrome. It builds the actual 0.0.48 source (pinned commit
`879c6b9b905f929a711369ef480176ed81614b88`) and the candidate source using the
test fixture builder, including a stable test identity and
installed-version marker solely for the historical baseline reload check.
The baseline fixture omits the retired native messaging permission. It does not simulate an old manifest version.

In a disposable, initially signed-out profile, enroll a local PDF, online PDF
and webpage, assign a category and distinct reading statuses, navigate the
native local PDF reader to page 7, and wait for the generated 12-page metadata
and cover. Compare the record IDs, URLs, titles, statuses, category, local PDF
page, total pages, cover SHA-256, extension ID and permissions before and after
the file replacement and automatic runtime reload. Restart the browser without
reinstalling and verify that the native reader resumes at page 7.

Both jobs must pass. Reports are available as workflow artifacts. The
file replacement harness tests the browser activation and persistence boundary;
it does not validate the signed CRX browser update transport,
authenticated Cloud Sync, signed-in Off mode, or cross-device continuation
after upgrade. Those are separate acceptance cases. No production credentials
are used by this workflow.

## Authenticated Cloud Sync upgrade (production)

The protected independent-host workflow's `cloud_upgrade` scenario uses
the same pinned 0.0.48 release and candidate payload. The sender enrolls a
unique synthetic local PDF, assigns a category and reads page 7. Both hosts
must preserve the original account credential (verified without exporting
it), extension/device identity, record/category/status, server settings,
page, cloud revision, PDF object identity and digest, cover identity and
digest, and total pages through automatic reload and browser restart.
The receiver waits for the sender's upgrade-ready cloud record before
upgrading; only after both upgrades does it open the archived PDF and
publish page 3 and a rename back to the sender. Execute both directions
on the same candidate commit before merging. Archive equality is evidence
of stable stored objects, not a count of transient network requests.

## Shared production test account settings

Every dispatched production scenario explicitly declares its complete settings
policy. A single protected preparation job authenticates using the dedicated
acceptance account and sets the policy through the versioned Settings API.
Both browser runners independently read and verify that policy and its revision
before and after acceptance. The final verifier requires the same revision.
Production workflows sharing this account are serialized; PR smoke tests are
separate and never use the account. No scenario restores the previous settings.

| Scenario | Mode | Sync local PDF | Store online PDF | Online preference |
| --- | --- | --- | --- | --- |
| progress | Cloud | Off | Off | source |
| library_storage | Cloud | Off | On | cloud |
| local_pdf_storage | Cloud | On | Off | source |
| cloud_upgrade | Cloud | On | On | cloud |
| off_upgrade | Off | Off | Off | source |

Production authorization uses the repository's pinned `ORNA_CRX_PUBLIC_KEY`
and `ORNA_CRX_EXTENSION_ID`. The preparation job checks their correspondence,
and both disposable browser payloads use that public manifest key, including
both sides of historical file-replacement tests. No production private key is
used. This validates Cloud APIs under the approved client ID, not the signed
CRX install/update transport or client-code attestation. PR smoke and isolated
upgrade fixtures retain their separate test identity. Isolated backend fixtures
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
permissions across actual payload replacement, automatic reload and restart.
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

After Website #201 is deployed and migration 0042 is verified, the
**Production synthetic cloud clear** workflow can exercise the actual
Console password-confirmed clearing operation. Use reviewed main only:

```sh
gh workflow run production-cloud-clear.yml --ref main -f confirm=true
```

For diagnosis, dispatch the same workflow with `confirm=false`. It checks
identity, active devices, status and metadata inventory, then stops before
any clear request. Fixed stage/reason codes and HTTP status (when available)
identify failures without logging record content or credentials. Evidence
reports whether a clear start request was forwarded; forwarding alone is
not proof of deletion.

The explicit confirmation authorizes deletion **only** of recognised CI
fixtures in the dedicated acceptance account. The protected environment and
shared concurrency group are the same as for production export. No PR jobs
receive credentials. Before issuing a clear request, the workflow verifies
the signed-in email, zero active extension sessions, no pending clear or
upload, and a nonempty metadata export containing exclusively known
test fixture titles and source URL namespaces. Every exported progress
row must correspond to a known fixture. The export and status counts must
match exactly, including no hidden tombstones, and the observed reset and
settings versions must remain unchanged. Any unrecognised record or
inventory mismatch stops the run without authorizing a clear. Do not
weaken these checks to clear real data. If the inventory is empty, first
populate it through an existing production synthetic sync scenario.

The workflow then uses Chromium to confirm the password in the actual
Console and verifies success, zero remaining catalog/progress/uploads,
a second real metadata download with no rows, unchanged account and
subscription, and Cloud Sync Off. No record content, credentials or
screenshots are uploaded or logged. This is logical clearing acceptance;
physical R2 reclamation and interruption/retry are covered by the
Website isolated integration tests. The workflow leaves Cloud Sync Off;
the existing scenario coordinator can re-enable ordinary synchronization
on a later run. No new runtime code, schema or extension release is needed.
