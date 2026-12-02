# Native PDF page acquisition research (#86)

Research only; no production permissions, behavior, or version changes.
The objective is an exact current page from Chrome's native viewer, not a
screenshot recognizer, replacement viewer, or protected-frame access.

## Verified evidence

- [Chrome 158 viewport bridge](https://github.com/SwordInfra/Orna/actions/runs/46822265526):
  full-page local and HTTP PDFs, same-origin embed and iframe, pages 2→5→3.
  No viewport messages or verified page values in the isolated-world probe.
- [Stable/Dev automation](https://github.com/SwordInfra/Orna/actions/runs/46834347696):
  Chrome 158.0.8127.36 Stable and 160.0.8171.0 Dev. Ordinary unpacked
  extensions had no automation.getTree binding. Both local fixtures completed
  2→5→3; both online fixtures observed absent API at page 2 and subsequently
  timed out scrolling to page 5. The workflow failed on that unrelated
  scroll assertion, not because a supported API returned an incorrect page.
  The current [manifest feature definition](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/extensions/common/api/_manifest_features.json)
  explicitly restricts automation to trusted allowlisted/component extensions.
  Older Dev-channel documentation does not establish current access.
- The [native PDF engine](https://chromium.googlesource.com/chromium/src/+/main/pdf/pdf_view_web_plugin.cc)
  already exposes GetMostVisiblePageIndex internally. This does not establish
  an extension-facing binding.
- The [viewer scripting bridge](https://chromium.googlesource.com/chromium/src/+/lkgr/chrome/browser/resources/pdf/pdf_viewer_base.ts)
  emits viewport geometry, not an explicit page index. A supplementary
  MAIN-world experiment on ordinary same-origin embedder HTML tests whether
  the normal message bridge is exposed there. No protected frame injection.
- [mimeHandler](https://developer.chrome.com/docs/extensions/reference/api/mimeHandler)
  hands the stream to a third-party handler; fallback to the native handler
  unloads the handler page. It is not a native page observation API.

## Proposed upstream read-only API (not implemented)

Request an extension API such as `browser.pdf.getReadingPosition(tabId)`.
For an authorized tab showing a top-level native PDF, return the one-based
current most-visible page (matching the native toolbar) and optionally the
page count. Return null if loading, unavailable, or not a native PDF.
Reject unauthorized tabs and respect revoked host/file permissions.
Do not expose PDF bytes, page text, screenshots, frame handles, or private
APIs. Bind the reply to the tab's current document and reject stale results
after navigation. An optional future page-change event could avoid polling.

Browser-side implementation can use the existing PDF document helper / engine
page query and verify that its semantics match the native toolbar, including
two-page and partial-page layouts. Test backward/forward navigation, local and
HTTP documents, tab isolation, navigation races and permission revocation.

This is an internal proposal for review, not an existing Chrome API or a
submitted upstream request. See [Chrome feature request guidance](https://developer.chrome.com/docs/extensions/support/request-feature).

## Follow-up: MAIN world and continuous scroll (research only)

[Run 46845833258](https://github.com/SwordInfra/Orna/actions/runs/46845833258)
confirmed that the authorized same-origin HTML embedder in MAIN world received
native viewport events, but no explicit page identifier. Its iframe control
received none. Direct local/HTTP PDFs were previously tested only in the
isolated world; the new probe includes them in MAIN world as well.

The viewport is screen-relative to the most visible page, not a document-wide
offset. The Chrome source computes the page index internally and emits only
its geometry. The previous trace for page 2→5 was capped at 128 observations,
so two detected discontinuities were insufficient evidence of three transitions.
The probe now drains after each wheel input batch, counts any dropped events,
and compares a research-only uniform-page continuous-scroll model anchored at
the fixture's requested page 2 against independent native ground truth for
3→5→4→2. No oracle page is fed back into the candidate model. A matching
sequence would not establish a reliable arbitrary-navigation API: identical
page dimensions and screen positions can belong to different pages. Direct
jumps, zoom, rotation, mixed sizes, multi-column layout and background tabs
remain outside the model's assumptions. Never use it for product progress.

### Results and next falsification experiments

Run [46850189980](https://github.com/SwordInfra/Orna/actions/runs/46850189980)
completed successfully for commit eac6e9c. Both top-level local and online
PDFs exposed no geometry in either world. Same-origin iframe and isolated
embed also exposed none. MAIN-world same-origin HTML embed matched all four
continuous-scroll samples (3, 5, 4, 2) with 66, 174, 12 and 170 events,
respectively, and zero probe-buffer drops. This is four samples on one
uniform fixture, not a general accuracy claim.

The next experiment adds immediate native jumps to 7, 2, 9, driven only by
external CI instrumentation. Compare independently observed settled rectangles
for distinct native pages, and record candidate estimates without re-anchoring.
Test two extension-owned embedder controls: a packaged synthetic PDF, and
a Blob made from the authorized loopback fixture. Neither is a product
viewer; the existing native viewer remains the renderer. These pages exist
only in the disposable test payload; the shipped manifest/CSP is unchanged.
If native load cannot be verified, report it separately from absent geometry.

## Internal global scroll transport vs. outer-document observability

Run [46851923487](https://github.com/SwordInfra/Orna/actions/runs/46851923487)
proved that all three embeds (HTML, packaged PDF, HTTP Blob) can emit viewport
geometry, but their immediate native jumps to 7, 2, 9 all returned the same
settled rectangle. Each estimator returned 3, 3, 3. Do not ship that model.

Chromium's [internal plugin wrapper](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/chrome/browser/resources/pdf/pdf_internal_plugin_wrapper.ts)
does transport document-wide offsets via syncScrollToRemote and
syncScrollFromRemote on its private MessageChannel. The external scripting
protocol does not expose those messages. Do not attempt to bind or intercept
the protected internal channel.

A final standard-Web-API comparison checks whether those changes are reflected
in the authorized outer document: window/document scroll offsets, embed
scroll offsets and bounding rectangle, visualViewport offsets, and scroll/
scrollend event counts. Record independent native jumps even for top-level PDF
and iframe controls where no viewport messages exist. A plain HTML positive
control must report its own 500px scroll and event, to establish probe validity.
Invariant values across different native pages disprove an absolute signal;
varying values alone are not evidence of page identity. No change to product
code, manifest, or version. No protected-frame access by the candidate.

## PDFium PageOpen runtime verification (synthetic fixtures only)

After run 46856383384 (attempt 2), all six native PDF configurations
showed invariant outer scroll offsets and no scroll events even during
direct jumps. The plain HTML 500px scroll control succeeded. Do not
continue treating outer scroll as a candidate.

The next probe validates the PDFium document action mechanism in real
Chrome rather than assuming the source call is observable at runtime.
Chromium's own PDF JavaScript tests use a native Viewer beepCount counter.
Use only synthetic PDFs: a plain negative control, a document OpenAction
positive control, and a per-page PageOpen action. Each action calls
app.beep(0) once. The existing external CI oracle records the counter
after initial page 2, scrolling to page 3, and jumps to 7, 2, 9.
No page index is encoded in the beep count. No original PDF is altered,
no network or dialog action is used, and no extension permission changes.
Even a positive result proves only native callback execution, not an
extension-facing page API or a viable production transport. The external
scripting message switch does not forward beep messages to embedders.

Sources:
- https://chromium.googlesource.com/chromium/src/+/refs/heads/main/chrome/browser/resources/pdf/pdf_viewer.ts
- https://chromium.googlesource.com/chromium/src/+/refs/heads/main/chrome/browser/resources/pdf/pdf_viewer_base.ts

### PageOpen result and boundary follow-up

Run 46862701602 (2e3dcdc): both synthetic controls passed. PageOpen
counts at pages 2,3,7,2,9 were 2,2,3,4,5. One wheel sample therefore
did not trigger a callback while all three direct jumps did.
The Chromium engine's ScrolledToYPosition invokes CalculateVisiblePages,
which computes the engine's most-visible index and calls SetCurrentPage.
SetCurrentPage suppresses callbacks when the index is unchanged or the
form/document action prerequisites are not met. The missed callback
alone does not prove scrolling never reaches SetCurrentPage. The next
probe records a delayed sample and individual wheel steps across the page
boundary, without encoding page numbers into the PDF or forwarding events
to the extension. This remains internal test evidence, not a candidate
production API.

Related CI: Chrome upgrade retention run 46862701303 failed twice at
library initialization after payload replacement. The old worker target's
disappearance is not sufficient proof that registration has completed
(it can also disappear on idle shutdown). The external CI driver now
checks the exact enabled target version in the extensions manager before
opening the library. Retention and automatic reload evidence assertions
remain unchanged. This is a test readiness hypothesis, not a proven
product bug fix.
