# macOS Safari support (experimental)

Tracking issue: [#126](https://github.com/SwordInfra/Orna/issues/126).

## Development build

The Safari payload is derived from the shared Chromium manifest and the same runtime
files. It is intentionally excluded from release and installer publication. Use a
separate, new directory:

```sh
mkdir -p dist
node scripts/build-safari-payload.mjs dist/safari
```

In Safari 18.4 or later enable developer features, then use Add Temporary
Extension to select the generated folder. Safari 26.3.1 is the device used in
the original native PDF prototype. This is not a supported production version
matrix or a guarantee that this build works on any particular Safari release.

## Foundation and API audit

| Capability | Experimental build |
| --- | --- |
| Browser identity | macOS Safari distinct from Chrome and Edge; no Chromium extension settings URL |
| Manifest | MV3 nonpersistent background document (Safari only); removes Chromium-only idle, offscreen, identity and native messaging permissions; retains the common file URL host declaration for native acceptance; adds scripting and required activeTab for explicit diagnostics |
| Host permissions | Retains existing HTTP(S) authorization flow; real Safari grants and persistence still need device testing |
| Native PDF progress | Opt-in geometry diagnostic for a saved native PDF; verified-layout automatic capture or individually confirmed pages use existing progress and cloud sync |
| File access | Installation-time file URL declaration; direct background file reads for explicitly enrolled local PDFs; actual authorization and read success require native Safari verification |
| Covers | Shared PDF.js and webpage renderer runs in the Safari background document; no offscreen API or extra tab; native Safari acceptance pending |
| Reading duration | Skips sampling if idle or session storage API is absent; does not invent foreground reading time |
| Account | Ordinary consent tab, S256 PKCE, session-persisted transaction, fixed callback; server deployment and real Safari validation required |
| Alarms / tabs / storage / lifecycle | Shared APIs retained; actual browser behavior and background wakeup need device validation |
| Installation | Temporary developer build only; no native runtime dependency |

## Native PDF geometry experiment (phase 2)

Build the development payload above (or download the PR CI artifact
`orna-safari-dev-*`). It includes the existing vendored PDF.js and a bundled
Safari-only injected script, so no external Prepare.command or download is needed.

1. Load the generated extension in Safari and grant website access.
2. Open an online PDF in the native reader and save it in Orna.
3. Open the popup on that PDF and click **Safari page experiment**. Keep the
   popup open until parsing finishes, then close it.
4. Compare the overlay page estimate with the document's actual pages. Test
   scrolling forward/backward and jumps to pages near the start, middle and end.
5. Copy the overlay report (if clipboard is unavailable, select/copy its text).
   Report the number of scrollbars and any blank areas, along with actual page
   numbers. Close the overlay to restore the original styles.

The model uses the V2.1 scale 1.2, page gap 16 pt and vertical margin 18 pt.
An experimental 0.6% height allowance (at least 8 px) yields 16607 px for the
17-page Letter sample (previous successful manually chosen height: 16600 px).
This is deliberately not assumed accurate on other documents or after native
zoom. Metadata extraction is O(N); page location is O(1) for equal heights
and O(log N) otherwise. No page rendering, OCR or screenshot matching occurs.
The page fetch is capped at 96 MiB, with a 20-second inactivity deadline and
bounded chunk transfer; geometry is capped at 20000 pages and 10 million CSS
pixels. PDF.js uses the current Orna vendored version rather than the older
standalone probe version. This requires real Safari compatibility verification.

The diagnostic initially aligns the explicit #page target (or page 1) and
shows an estimate at the viewport center; explicit jumps align page tops.
A viewport resize or fragment change invalidates sampling; close/restart the
experiment to re-estimate. Closing, leaving the page or removing the saved
record restores the styles. A document-scoped ticket prevents a same-URL
reload from applying stale geometry. The report contains no PDF text or URL.
Unverified estimates are not written to normal records, backup or cloud sync; the explicitly enabled experimental automatic mode is described below.

## Confirmed progress and resume (phase 3 foundation)

The overlay now has a separate **Actual page** field and **Save verified page**
button. This is a temporary validation mechanism, not the intended final
automatic tracking UX. The field is deliberately not pre-filled with the
geometry estimate. Enter the actual page after checking the document, then
save. The background accepts only the extension's top-level, currently active
PDF tab matching the saved record, with a valid page and matching progress
revision. Changes to the saved page or account invalidate the overlay; a stale
session must restart rather than overwrite a remote/imported revision.
Repeated confirmation of the same page does not advance its timestamp;
backwards reading is supported. All confirmed updates use the existing
serialized record queue and portable v2 progress, and notify the existing
cloud lifecycle for eligible records. No new cloud protocol or storage key
is introduced.

Close the PDF tab and select **Continue Reading** from My Records. It opens
the existing native URL with `#page=N`. When explicitly restarting the
experiment, the fragment takes precedence over the saved page and the
candidate layout is aligned after initialization. An existing open PDF tab
is focused as usual. Real-device validation of the message sender fields,
restart persistence, fragment navigation, local file access, sign-in and
end-to-end Cloud Sync is still required. Signed cloud reader URL aliases use the shared account-scoped reader identity described below. Automatic progress remains experimental and opt-in, as described below.

## Experimental automatic saving

After starting the PDF experiment, enter the actual page shown by the native
reader and click **Verify & enable auto-save**. Move to another location
(at least one quarter of the page count away, minimum two pages for documents
of three or more pages; one page for a two-page PDF), check the actual page,
and repeat. Both observations must match the estimate and their scroll
coordinates must be in the expected order. This is user-verified evidence,
not an authoritative native page API. Single-page PDFs remain manual.

After successful verification, scroll using the **outer** scrollbar. A
changed page after 800 ms of settled outer scrolling is saved using the
existing portable v2 record and Cloud Sync lifecycle when enabled. Initial
layout, activation itself, background-tab scrolling and programmatic diagnostic
jumps do not save an automatic page. Duplicate pages do not advance the
revision. A short scroll-and-close may precede the debounce and lose its
last sample.

The background verifies the active tab, exact URL, document ID where
available, per-tab session token, page count, account scope and expected
record revision before committing. The authorization is stored in extension
session storage (up to 12 hours), so it survives worker suspension, but is
not a permanent permission. Closing/navigating/reloading revokes it; layout
or viewport changes, fragment changes, manual saving, diagnostic jumping,
account changes, stale progress or a user stop disable automatic capture.
Reopen and verify again for a new document session. Only the existing
development payload exposes this functionality.

For acceptance, compare actual pages near the beginning and end, enable
auto-save, scroll both ways, inspect My Records and reopen with Continue
Reading. Test resize, tab switching, reload and concurrent cloud revision
changes. Safari's internal scrollbar and native zoom can change position
without a detectable outer scroll or DOM geometry change; two checkpoints
cannot prove every page accurate. Do not use this experimental mode on a
document with mismatching estimates. Real Safari validation is required
before enabling it by default. Local PDF bytes and native internal-scroll accuracy remain separate gates.

## Online PDF cloud reader identity

Safari now uses the same account-scoped PDF tab matcher as Chrome visual
progress. The stable cloud reader path is the existing alias stored by the
common Continue Reading operation; the original saved record URL and ID
remain the cloud progress identity. The popup resolves the currently active
PDF tab through the background before enabling capture, and resolves it again
after reading page dimensions. Only an existing saved PDF and the currently
signed-in account's alias are accepted. A rotated signature for the same
archive path is supported, but navigation or a different archive path
requires a new capture session. The signed URL is used only to fetch native
PDF bytes, with cookies omitted, redirects rejected and no referrer. It is
not enrolled as a second record or uploaded as the source URL.

Confirmed and opt-in automatic page writes use the original record ID,
existing revision guard and Cloud Sync lifecycle. An account mismatch,
removed alias or stale revision prevents writing. Continue Reading obtains
a fresh signature and appends the current page as `#page=N`. The Linux
integration test covers open, confirmed capture, cloud push and reopening
with a new signature using mocked production API responses. Native Safari
PDF injection, signed-download behavior (including expiry), and actual
cross-device production synchronization still require real-device acceptance.

## Local PDF upload experiment

The Safari development manifest retains the common required host permission
`file:///*`. This is an installation-time declaration, not proof of a user
grant: Apple may ignore file-scheme declarations and the compatibility
permission query may return false. The shared local source distinguishes
reported grants from the ability to attempt a read. Safari may attempt a
browser-enforced direct file fetch when this permission is declared; Chrome
and Edge retain their explicit file-access gate. No native helper, persistent
PDF copy, or new cloud upload protocol is introduced.

To exercise the actual product, install/reload the Safari development build
and observe the permissions shown by Safari. Open a local PDF, add the
current record, and enable Orna Cloud with local PDF synchronization and the
existing catalog consent. Close the original PDF tab and popup. The existing
background upload queue reads the saved original file URL directly, validates
the PDF header, and uses the existing R2 multipart upload. A file read failure
is reported on the record's cloud indicator with a retry action; it does not
mark the PDF as stored or invent a permission grant. A separate thumbnail
generation failure is reported through the usual cover status. The absolute
file path stays local.

Acceptance requires a real Safari: confirm that the cloud indicator reaches
stored after closing the source tab, open the archived PDF on another device,
and check the total pages/cover. Also test an unavailable file, retry after
restoring access, and disabling local PDF sync. A successful upload with all
source tabs closed demonstrates actual background byte access. Unit tests
simulate permission queries, file reads, cloud consent, rejection, abort,
retry after a background restart and completed R2 upload; they cannot establish
the real browser permission grant. If Safari rejects direct reads, the
path-only architecture remains unavailable and an alternative must be chosen.

## SwordLab sign-in

Safari uses a normal browser tab rather than Chromium's identity API. The
server counterpart is [swordlab-website#60](https://github.com/SwordInfra/swordlab-website/pull/60).
It must be deployed before testing against the production endpoint. No native
application, alternate account system, new cloud API or D1 migration is needed.

The extension requests access to the SwordLab origin on explicit sign-in.
It creates one consent tab, stores the state and verifier in extension session
storage for up to ten minutes, and accepts the fixed HTTPS fragment callback
only from that tab. The transaction survives background suspension.
Successful exchange uses the existing token storage and cloud initialization,
returns to the library, and closes only the authorization/account tabs it owns.
Cancel or closing the authorization tab discards the transaction. The
authorization code remains single-use and expires after two minutes.

For real-device acceptance, install the Safari development artifact, grant
SwordLab website access, sign in, approve the request, verify the library
return and account identity, and test cancellation, repeat sign-in,
worker suspension, sign-out and Cloud Sync. Chrome and Edge retain their
existing identity API flow.

## Cover generation

Safari does not provide Chromium's offscreen-document API. Its experimental
manifest instead selects a nonpersistent background HTML document (MV3),
which runs the same background module and invokes the existing document-side
cover renderer directly. Chromium continues to use its original service worker
and offscreen document. There is no extra tab, native application or custom
PDF reader. Only saved records are eligible; original source permissions and
cloud download authorization remain mandatory.

Both paths reuse the same PDF.js thumbnail and page-count extraction,
IndexedDB cache, record status and Cloud Sync metadata contract. The Safari
path also cancels timed-out fetch/render operations without closing its
background document. Previously recorded unsupported-renderer errors are
retried once; other old failures and ready covers are not reset.

For native acceptance, save an online PDF, verify the thumbnail and actual
total pages, close the popup while rendering, retry a failed download, and
restart Safari to check recovery. Repeat with Cloud Sync and an ordinary
webpage. Local-file bytes remain a separate permission/reader gate and are
not assumed accessible just because Safari has a DOM background.

## Native CI gate for local PDF access

PR #149 introduces the path-only experiment, not a verified Safari capability.
The macOS 26 CI job loads the actual generated extension through Safari's
temporary extension UI. Its test-only background entry is not included in the
distributed extension. It reads synthetic PDF fixtures via the real browser
API, compares SHA-256 with the host-created fixtures, closes the original
native tab, tests a second never-opened file, and exercises cover rendering
and the shared multipart upload path against deterministic cloud responses.
No production R2 transfer or production account login is established by
this fixture-based acceptance.

First hosted run: [46793847082](https://github.com/SwordInfra/Orna/actions/runs/46793847082).
macOS 26.7.2 / Safari 27.2 displayed the operating system authentication
sheet for allowing unsigned extensions. No extension-background evidence
was emitted. This is an installation infrastructure blocker, not proof of
file URL access or denial. Do not disable local-file or cross-origin
restrictions, alter the OS authorization database, or substitute WebKit
for Safari to mark the native test successful. A dedicated, logged-in
macOS test runner with the normal unsigned-extension authorization (or a
properly signed extension) is required. Use the JSON report to distinguish
a blocked run from native file read errors. Production R2 byte integrity
and independent-device acceptance remain required if the native file path
passes.

## Next steps

Verify automatic
layout, page counts, actual scroll positions, native zoom and long-document error.
Two scrollbars are visually acceptable only if internal scroll cannot silently
corrupt progress. Read local PDF bytes and verify permissions rather than assuming
that script injection proves byte access. Restore via `#page=N` and reconcile
outer scroll after layout before automatic saving. Validate the confirmed-page
writer and existing cloud synchronization contracts on real Safari. Do not depend on Orna.app or a custom PDF
viewer. Keep official installation and production publication disabled until
real Safari acceptance tests pass.

References: [Apple browser compatibility](https://developer.apple.com/documentation/safariservices/assessing-your-safari-web-extension-s-browser-compatibility),
[temporary extension installation](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension).
