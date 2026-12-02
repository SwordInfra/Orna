# Browser upgrade retention acceptance (#87)

The Linux acceptance workflow runs independently on real Microsoft Edge and
Google Chrome. It builds the actual 0.0.48 source (pinned commit
`879c6b9b905f929a711369ef480176ed81614b88`) and the candidate source using the
direct-distribution builder, including the stable public extension key and
installed-version marker. It does not simulate an old manifest version.

In a disposable, initially signed-out profile, enroll a local PDF, online PDF
and webpage, assign a category and distinct reading statuses, navigate the
native local PDF reader to page 7, and wait for the generated 12-page metadata
and cover. Compare the record IDs, URLs, titles, statuses, category, local PDF
page, total pages, cover SHA-256, extension ID and permissions before and after
the file replacement and automatic runtime reload. Restart the browser without
reinstalling and verify that the native reader resumes at page 7.

Both jobs must pass. Reports are available as workflow artifacts. The
file replacement harness tests the browser activation and persistence boundary;
it does not validate the macOS/Windows installer or Native Host transaction,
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

This scenario requires an already-enabled, dedicated production test
account. Signed-in Off mode requires a separate Off account; do not disable
the cloud test account or delete its data to test Off.

## Signed-in Cloud Sync Off (production)

Dispatch `production-cross-runner.yml` with scenario `off_upgrade` and
pair `mixed` on the candidate PR branch. Configure an independent verified
account already in Off mode in the protected acceptance environment using
`ORNA_OFF_TEST_EMAIL` and `ORNA_OFF_TEST_PASSWORD`. The existing Cloud
account credentials are not used in this scenario. The test fails closed
if either secret is missing or the account is not already Off; no settings
mutation or data deletion is performed.

Both real browsers enroll distinct device-local fixtures and verify
the original login, unchanged Off configuration, no local archive status
entries, stable extension ID, record/category/status, page, cover and
permissions across actual payload replacement, automatic reload and restart.
The final verifier checks both independent host reports and disjoint fixture
URLs. Actual native installer/host upgrade and rollback remain deferred
until the installation architecture is stable.
