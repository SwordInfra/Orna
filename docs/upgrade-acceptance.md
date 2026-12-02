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
